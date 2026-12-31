---
title: "Factory App Core — punto di ingresso (`factory_app_core_factory_app_entry`)"
---

# Factory App Core — punto di ingresso (`factory_app_core_factory_app_entry`)

## Introduzione

Questo modulo è il **punto di ingresso dell'applicazione ESP-IDF** per il firmware di recupero factory. Implementa l'unico simbolo esportato richiesto da ESP-IDF — `app_main` — in tutte le cinque varianti di scheda attivamente supportate del gruppo `factory_app_core`. Le sue responsabilità sono:

1. Ripristinare i registri della partizione OTA da un backup della flash (prima di qualsiasi altra operazione).
2. Avviare l'hardware del display e degli input nell'ordine corretto, specifico per la scheda.
3. Rilevare le partizioni flash disponibili e i file payload della scheda SD.
4. Costruire e visualizzare il menu di recupero.
5. Eseguire un loop di eventi infinito che accetta input da tasti fisici, un encoder rotativo e il touchscreen.

Il modulo esiste come cinque file sorgente quasi identici, uno per scheda, che vengono compilati in binari indipendenti. Le differenze si limitano alla chiamata del driver LCD, alle costanti di geometria dello schermo e — su due schede — ai passaggi aggiuntivi di inizializzazione del bus/expander imposti dai vincoli di condivisione dell'hardware.

| File sorgente della scheda | Driver del display | Metodo di ingresso in factory |
|---|---|---|
| `boards/esp32s3_8048s070c/Factory/main/main.c` | EK9716 (parallelo RGB, 800 × 480) | Comando software `[ESP444]FACTORY` |
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/main.c` | ST7796 (SPI, 320 × 480) | Comando software `[ESP444]FACTORY` |
| `boards/esp32s3_hmi43v3/Factory/main/main.c` | RM68120 (parallelo i80) | Comando software `[ESP444]FACTORY` |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/main.c` | ST7796 (parallelo i80) | Comando software `[ESP444]FACTORY` |
| `boards/pibot_pendant_v1_0/Factory/main/main.c` | ILI9341 (SPI, 240 × 320) | Hook del bootloader personalizzato (tasto premuto all'accensione) **oppure** comando software |

---

## Modulo nel contesto

`factory_app_core_factory_app_entry` è una foglia del sotto-albero `factory_core`. Tutto il contesto di livello superiore si trova in [factory_core.md](factory_core.md) e [factory_app.md](factory_app.md). I sotto-moduli fratelli a cui `app_main` delega a runtime sono:

| Documentazione dei moduli fratelli | Responsabilità |
|---|---|
| [factory_menu_system.md](factory_menu_system.md) | Modello dati del menu, navigazione, rendering |
| [factory_update_actions.md](factory_update_actions.md) | Flash del firmware/delle risorse, selezione della partizione OTA |
| [factory_visual_feedback.md](factory_visual_feedback.md) | Barra di avanzamento, schermata flash, visualizzazione del risultato |
| [factory_snapshot.md](factory_snapshot.md) | Cattura della schermata di debug su scheda SD |
| [factory_input_dispatch.md](factory_input_dispatch.md) | Dispatch unificato di tasti/touch/encoder |
| [factory_hardware_drivers.md](factory_app.md) | Driver LCD, touch, tasti, encoder e buzzer della scheda |
| [factory_graphics.md](factory_graphics.md) | Disegno di pixel di basso livello (`gfx_*`) |
| [factory_sdcard.md](factory_sdcard.md) | Montaggio / smontaggio SD / verifica della presenza dei file |
| [factory_logging.md](factory_logging.md) | Utilità per silenziare i log |

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "factory_app_core_factory_app_entry - app_main"
        A[app_main] --> B[restore_otadata_from_backup]
        A --> C[Inizializzazione hardware]
        A --> D[Rilevamento partizione]
        A --> E[Costruzione del menu]
        A --> F[Ciclo principale degli eventi]
    end

    subgraph "Inizializzazione hardware - ordinata"
        C --> C1[factory_log_silence_sd_stack]
        C --> C2["Bus I2C + espansore IO TCA9554\nsolo hmi43v3"]
        C --> C3[Inizializzazione driver display]
        C --> C4[Abilitazione retroilluminazione]
        C --> C5[gfx_init]
        C --> C6[buttons_init]
        C --> C7[encoder_init]
        C --> C8[touch_init]
        C --> C9[buzzer_init]
    end

    subgraph "Ciclo principale degli eventi"
        F --> F1["snapshot_check()\nif ENABLE_SNAPSHOT"]
        F --> F2[encoder_read]
        F --> F3["button_wait_press(100 ms)"]
        F --> F4[touch_read]
        F2 --> G[menu_move]
        F3 --> H[dispatch_button]
        F4 --> I[touch_hint_hit_test]
        I --> H
    end

    subgraph "Moduli correlati"
        H --> J[factory_input_dispatch]
        J --> K[factory_menu_system]
        J --> L[factory_update_actions]
    end
```

---

## Percorsi di accesso alla partizione factory

Il modo in cui il dispositivo raggiunge `app_main` nella partizione factory è diverso tra la scheda pibot e tutte le altre:

```mermaid
flowchart LR
    subgraph "pibot_pendant_v1_0"
        PB1["Power on\n+ button held"] --> PB2["Custom bootloader hook\nbootloader_before_init in hooks.c"]
        PB2 --> PB3["backup_and_erase_otadata()\nat offset 0xB000"]
        PB3 --> PB4["Impostazione boot → partizione factory"]
        PB4 --> PB5["esp_restart()"]
        PB5 --> PB6["app_main - partizione factory"]
    end

    subgraph "Tutte le altre schede"
        OB1["Firmware principale in esecuzione"] --> OB2["User sends\n[ESP444]FACTORY command"]
        OB2 --> OB3["esp444.cpp:\n1. Back up otadata → 0xB000\n2. Erase otadata\n3. Set boot → factory\n4. esp_restart()"]
        OB3 --> OB4["app_main - partizione factory"]
    end
```

> **Invariante chiave:** in entrambi i percorsi, il chiamante esegue il backup dell'`otadata` corrente all'offset flash `0xB000` *prima* di cambiare il puntatore di boot alla factory. `restore_otadata_from_backup()` all'interno di `app_main` è simmetrico a entrambi i percorsi.

---

## Ripristino dei dati OTA

La prima azione di `app_main` — prima della visualizzazione, prima di qualsiasi interazione dell'utente — è `restore_otadata_from_backup()`. Questa funzione ripristina il selettore di slot OTA di ESP-IDF, così che il riavvio dall'interno della recovery ritorni alla partizione di applicazione precedentemente attiva corretta, non alla partizione factory.

### Layout del flash (regione di backup)

```
0x00000  Bootloader
         ...
0x0B000  ◄── OTADATA_BACKUP_OFFSET (4 KB sector, below partition table)
         [0x00 – 0x1F]  OTA Entry 1     (32 bytes)
         [0x20 – 0x3F]  OTA Entry 2     (32 bytes)
         [0x40 – 0x43]  BACKUP_MAGIC    = 0xAA55AA55
         ...
0x0C000  Partition table
0x0D000  NVS
         ...
0x10000  ◄── OTADATA_OFFSET (active otadata — two 4 KB sectors)
0x11000
```

> **⚠ È richiesto `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`.** L'offset `0xB000` si trova sotto la prima partizione normale. ESP-IDF interrompe le scritture lì per impostazione predefinita. L'app factory è intenzionalmente uno strumento di recupero privilegiato.

### Diagramma di flusso delle decisioni di ripristino

```mermaid
flowchart TD
    A[app_main si avvia] --> B["esp_flash_read del magic\na 0xB040"]
    B --> C{magic ==\n0xAA55AA55?}
    C -- No --> D[Nessun backup valido - salta il ripristino]
    C -- Sì --> E["Leggi Entry1 di 32 byte da 0xB000\nLeggi Entry2 di 32 byte da 0xB020"]
    E --> F{Entrambe le voci\nsono tutte 0xFF?}
    F -- Sì --> G[Salta la scrittura - flash già cancellata]
    F -- No --> H["Cancella il settore 0x10000\nCancella il settore 0x11000"]
    H --> I["Scrittura Entry1 → 0x10000 se non vuoto\nScrittura Entry2 → 0x11000 se non vuoto"]
    I --> J[Dati OTA ripristinati]
    J --> K["Cancellazione settore di backup 0xB000\nper evitare un nuovo innesco"]
    G --> K
    D --> L[Continua inizializzazione hardware]
    K --> L
```

### Costanti OTA (identiche su tutte e cinque le schede)

| Costante | Valore | Scopo |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Indirizzo flash dell'otadata attivo |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Dimensione del settore di 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | Byte per descrittore di slot OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Indirizzo del settore di backup |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset della parola magica nel settore di backup |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinella che conferma l'esistenza di un backup valido |

> Queste costanti **devono corrispondere esattamente** ai valori usati in `esp444.cpp` del firmware principale (tutte le schede tranne pibot) o in `hooks.c` (pibot).

---

## Sequenza di inizializzazione hardware

`app_main` inizializza l'hardware in un ordine rigoroso. Deviare da questo ordine causa fallimenti invisibili (display vuoto, touch non reattivo).

### Sequenza condivisa (tutte le schede)

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant AM as app_main
    participant LOG as factory_log
    participant FL as esp_flash / OTA API
    participant DISP as Driver del display della scheda
    participant GFX as livello gfx
    participant HW as Pulsanti / Encoder / Touch / Buzzer

    RTOS->>AM: app_main() invocata
    AM->>LOG: factory_log_silence_sd_stack()
    AM->>FL: restore_otadata_from_backup()
    FL-->>AM: completato (backup trovato o assente - entrambi sicuri)
    Note over AM,DISP: Qui possono essere eseguite le parti aggiuntive specifiche della scheda - vedi la sezione successiva
    AM->>DISP: <board>_init()
    DISP-->>AM: ESP_OK o abort()
    AM->>DISP: <board>_backlight(true)
    AM->>GFX: gfx_init()
    AM->>HW: buttons_init()
    AM->>HW: encoder_init()
    AM->>HW: touch_init()
    AM->>HW: buzzer_init()
    AM->>AM: rilevamento partizione + creazione menu + draw_menu()
    AM->>AM: entra nel ciclo eventi infinito
```

### Vincoli di ordinamento specifici della scheda

Due schede impongono vincoli di ordinamento aggiuntivi a causa della condivisione dell'hardware:

```mermaid
graph LR
    subgraph "esp32s3_hmi43v3"
        H1["bus_i2c_init()\nBus I2C condiviso"] --> H2["io_tca9554_configure()\nControlli TCA9554:\n• Bit retroilluminazione LCD\n• Bit reset controller touch"]
        H2 --> H3["rm68120_init()\nInizializzazione display"]
        H3 --> H4["touch_init()\nBus I2C già attivo"]
    end

    subgraph "esp32s3_zx3d50ce02s_usrc_4832"
        Z1["st7796_i80_init()\nImpulso di reset del pannello emesso qui"] --> Z2["GPIO TFT_LED alto\nRetroilluminazione con GPIO semplice"]
        Z2 --> Z3["touch_init()\nDEVE seguire il display:\ncondivide TFT_RST_PIN"]
    end

    subgraph "Tutte le altre schede"
        O1["<board>_init()\nInizializzazione display"] --> O2["<board>_backlight(true)"]
        O2 --> O3["touch_init()"]
    end
```

**Motivazione di hmi43v3:** L'espansore IO TCA9554 controlla sia il bit di abilitazione della retroilluminazione LCD sia la linea di reset hardware del controller touch. L'espansore deve essere configurato prima dell'inizializzazione del display (altrimenti il display resta invisibile) e prima di `touch_init()` (altrimenti l'IC touch resta in reset).

**Motivazione di zx3d50ce02s_usrc_4832:** Il pannello del display e il controller touch FT6336U condividono un unico `TFT_RST_PIN` fisico. La routine `st7796_i80_init()` emette un impulso di reset che rilascia simultaneamente l'IC touch dal reset. Chiamare `touch_init()` prima dell'inizializzazione del display entrerebbe in conflitto con questa sequenza di reset.

---

## Flusso di avvio

```mermaid
flowchart TD
    Start([ESP-IDF chiama app_main]) --> SilenceLog[factory_log_silence_sd_stack]
    SilenceLog --> Restore[restore_otadata_from_backup]
    Restore --> BoardInit["board display init\nboard backlight on"]
    BoardInit --> Abort{Init returned\nESP_OK?}
    Abort -- No --> Die["esp3d_log_e error\nvTaskDelay 200 ms\nabort()"]
    Abort -- Sì --> GFX[gfx_init]
    GFX --> Input["buttons_init\nencoder_init\ntouch_init"]
    Input --> Buzzer[buzzer_init]
    Buzzer --> Parts["esp_partition_find_first app1\n→ has_app1 flag"]
    Parts --> BuildMenu[Costruzione dell'array menu_items]
    BuildMenu --> ProbeSD["probe_sd_files()\n→ sd_has_fw / sd_has_res"]
    ProbeSD --> DrawMenu[draw_menu]
    DrawMenu --> SnapCfg["gpio_config GPIO_NUM_0\nif ENABLE_SNAPSHOT"]
    SnapCfg --> Loop([Ciclo eventi principale])
```

---

## Rilevamento delle partizioni e costruzione del menu

Dopo l'inizializzazione hardware, `app_main` rileva il layout della flash e costruisce il menu di conseguenza:

```mermaid
flowchart TD
    A[Inizio: build del menu] --> B["Aggiungi: Boot app0 - sempre"]
    B --> C{La partizione app1\nesiste?}
    C -- Sì --> D["Aggiungi: Boot app1"]
    C -- No --> E
    D --> E["Aggiungi: Flash firmware SD → app0 - sempre"]
    E --> F{app1 esiste?}
    F -- Sì --> G["Aggiungi: Flash firmware SD → app1"]
    F -- No --> H
    G --> H["Aggiungi: Flash risorse UI SD - sempre"]
    H --> I["probe_sd_files()\nMonta SD, controlla la presenza di esp3dfw.bin\ne ui_resources.bin, smonta"]
    I --> J[draw_menu\nnell'intestazione mostra gli indicatori FW / RES]
```

`probe_sd_files()` monta la scheda SD, verifica l'esistenza dei file e poi la smonta immediatamente. I risultati (`sd_has_fw`, `sd_has_res`) governano gli indicatori visivi "FW" e "RES" nella riga di intestazione del menu. Le convenzioni di denominazione dei file SD sono documentate in [factory_sdcard.md](factory_sdcard.md).

---

## Ciclo eventi principale

Dopo l'inizializzazione, `app_main` entra in un ciclo di polling infinito. Non vengono creati altri task RTOS: l'intera app factory viene eseguita all'interno del singolo task `app_main`.

```mermaid
flowchart TD
    LOOP["while (1)"] --> SNAP{"ENABLE_SNAPSHOT\ndefined?"}
    SNAP -- Sì --> SC["snapshot_check()\ndebounce del pulsante GPIO0 / BOOT\n+ cattura su SD"]
    SNAP -- No --> ENC
    SC --> ENC

    ENC["encoder_read()\nnon bloccante"] --> ENC_UP{enc > 0?}
    ENC_UP -- Sì --> MU["menu_move(-1)  scorri verso l'alto"]
    ENC_UP -- No --> ENC_DN{enc < 0?}
    ENC_DN -- Sì --> MD["menu_move(+1)  scorri verso il basso"]
    ENC_DN -- No --> BTN
    MU --> BTN
    MD --> BTN

    BTN["button_wait_press(100 ms)\nbloccante con timeout"] --> DB["dispatch_button(btn)"]
    DB --> TCH

    TCH["touch_read()\nnon bloccante"] --> TP{"pressed &&\n!touch_was_pressed?"}
    TP -- No --> TWP
    TP -- Sì --> HT["touch_hint_hit_test(x, y)"]
    HT --> VB{vbtn != BTN_NONE?}
    VB -- No --> TWP
    VB -- Sì --> VFDB["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay 80 ms\ndraw_button_hints()"]
    VFDB --> DB2["dispatch_button(vbtn)"]
    DB2 --> TWP
    TWP["touch_was_pressed = touch.pressed"] --> LOOP
```

### Origini di input unificate da `dispatch_button`

Tutte e tre le origini di input risolvono in `dispatch_button(button_id_t)`:

| Origine di input | Condizione | Corrisponde a |
|---|---|---|
| `BTN_1` fisico | pressione | `menu_move(-1)` — scorrimento verso l'alto |
| `BTN_2` fisico | pressione | `menu_move(+1)` — scorrimento verso il basso |
| `BTN_3` fisico | pressione | `execute_selected_action()` — conferma |
| Passo encoder CW | `encoder_read() > 0` | `menu_move(-1)` |
| Passo encoder CCW | `encoder_read() < 0` | `menu_move(+1)` |
| Zona BTN_1 touch | tocco | `menu_move(-1)` |
| Zona BTN_2 touch | tocco | `menu_move(+1)` |
| Zona BTN_3 touch | tocco | `execute_selected_action()` |

Sulle schede ESP32-S3 senza hardware fisico, `BUTTON_n_PIN` e `ENCODER_n_PIN` sono `GPIO_NUM_NC`. Le relative chiamate di init e di lettura non eseguono alcuna operazione in modo silenzioso; il touch è l'unico input operativo.

Per i dettagli sull'implementazione del dispatch vedi [factory_input_dispatch.md](factory_input_dispatch.md).

### Debounce del touch

Un rilevatore di fronte di salita impedisce l'attivazione ripetuta mentre un dito viene tenuto premuto:

```c
touch_point_t touch = touch_read();
if (touch.pressed && !touch_was_pressed) {
    /* rising edge only — handle once per press */
    button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
    if (vbtn != BTN_NONE) {
        draw_button_hint_pressed(vbtn);
        buzzer_beep_short();
        vTaskDelay(pdMS_TO_TICKS(80));
        draw_button_hints();
        dispatch_button(vbtn);
    }
}
touch_was_pressed = touch.pressed;
```

La pausa di 80 ms tra `draw_button_hint_pressed` e `dispatch_button` fornisce un feedback visibile della pressione prima di eseguire l'azione.

### Strategia di hit-test touch

Le tre zone dei pulsanti virtuali coprono la parte inferiore dello schermo. L'hit-test utilizza strategie diverse per i confini delle colonne a seconda della larghezza canvas:

| Larghezza canvas | Strategia |
|---|---|
| ≤ 320 px (verticale) | Terzi semplici: `x < W/3` → BTN_1, `x < 2W/3` → BTN_2, altrimenti BTN_3 |
| ≥ 480 px (orizzontale / grande) | Confini nel punto medio tra le coordinate X effettive dei centri dei cerchi renderizzati — evita assegnazioni errate delle zone su schermi larghi, dove una semplice divisione in terzi non si allinea con le icone renderizzate |

---

## Sottosistema di snapshot opzionale

Quando `ENABLE_SNAPSHOT` è definito, `app_main` configura `GPIO_NUM_0` (pulsante BOOT) come input aggiuntivo. Premendolo in qualsiasi momento si acquisisce l'intero schermo in un file `.raw` numerato sulla scheda SD. Questa è una funzione di QA/debug; le build di produzione lasciano `ENABLE_SNAPSHOT` non definito.

```mermaid
flowchart LR
    GPIO0["GPIO_NUM_0 premuto"] --> SC["snapshot_check()"]
    SC --> ST["snapshot_take()"]
    ST --> MNT["sdcard_mount()"]
    MNT --> FN["snap_find_next_number()\nscansione snap000.raw … snap999.raw"]
    FN --> GB["gfx_snapshot_begin(filepath)"]
    GB --> RD{"Flash in\ncorso?"}
    RD -- Sì --> RF["draw_flashing_screen()\ndraw_progress(last %)"]
    RD -- No --> RM["draw_menu()"]
    RF --> GE["gfx_snapshot_end()\nchiusura file, smontaggio"]
    RM --> GE
```

Per i dettagli completi vedi [factory_snapshot.md](factory_snapshot.md).

---

## Convenzione di denominazione dei file SD

| Percorso | Significato |
|---|---|
| `/sdcard/esp3dfw.bin` | Immagine del firmware da flashare |
| `/sdcard/esp3dfw.ok` | Rinominato da `.bin` dopo un flash riuscito |
| `/sdcard/esp3dfw.bad` | Rinominato da `.bin` dopo un flash non riuscito |
| `/sdcard/ui_resources.bin` | Immagine della partizione delle risorse UI |
| `/sdcard/ui_resources.ok` | Rinominato dopo un flash riuscito |
| `/sdcard/ui_resources.bad` | Rinominato dopo un flash non riuscito |
| `/sdcard/snap000.raw` … | Snapshot dello schermo di debug (solo build `ENABLE_SNAPSHOT`) |

---

## Porting su una nuova scheda

Quando aggiungi una nuova scheda:

1. **Copia** il file `main.c` esistente più vicino (fa riferimento al tipo di bus del display: SPI, i80 o RGB).
2. **Sostituisci** l'include del display e la chiamata di init (`<board>_init()`, `<board>_backlight()`).
3. **Controlla la condivisione del reset:** se display e touch condividono un pin di reset, `touch_init()` **deve** seguire l'init del display (vedi `zx3d50ce02s_usrc_4832`).
4. **Controlla l'expander IO:** se qualche expander gestisce il backlight o il reset del touch, aggiungi l'init del bus + expander prima dell'init del display (vedi `hmi43v3`).
5. **Mantieni `OTADATA_BACKUP_OFFSET` allineato** con il valore presente in `esp444.cpp` del firmware principale (o in `hooks.c` per le schede con bootloader). Ricalcola se il bootloader della nuova scheda si estende oltre `0xB000`.
6. **Assicurati** che il `sdkconfig` di factory imposti `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`.
7. **Adatta le costanti del layout** (`MENU_START_Y`, `MENU_ITEM_H`, `FONT_WIDTH`, `BTN_CIRCLE_R`, i confini delle colonne touch) alla risoluzione di destinazione. Nei commenti nel codice dei file esistenti sono documentati i rapporti di scala utilizzati.

---

## Grafo delle dipendenze dei componenti

```mermaid
graph TD
    AM["factory_app_core_factory_app_entry\napp_main()"]

    AM --> ESPAPI["ESP-IDF\nesp_flash · esp_ota_ops\nesp_partition · esp_system"]
    AM --> FLOG["factory_logging\nfactory_log_silence_sd_stack"]
    AM --> DISP["Driver del display della scheda\nfactory_hardware_drivers"]
    AM --> GFX["factory_graphics\ngfx_init"]
    AM --> BTN["factory_buttons\nbuttons_init / button_wait_press"]
    AM --> ENC["factory_encoder\nencoder_init / encoder_read"]
    AM --> TCH["factory_touch\ntouch_init / touch_read"]
    AM --> BUZ["factory_buzzer\nbuzzer_init / buzzer_beep_short"]

    AM --> MENU["factory_menu_system\ndraw_menu / menu_move"]
    AM --> UPD["factory_update_actions\nexecute_selected_action"]
    AM --> VIS["factory_visual_feedback\ndraw_flashing_screen / draw_progress"]
    AM --> SNAP["factory_snapshot\nsnapshot_check"]
    AM --> INP["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]

    MENU --> GFX
    UPD --> ESPAPI
    SNAP --> GFX
    INP --> MENU
    INP --> UPD

    subgraph "solo hmi43v3"
        AM --> I2C["esp_lcd I2C bus\nbus_i2c_init"]
        AM --> EXPR["TCA9554 IO expander\nio_tca9554_configure"]
    end
```
