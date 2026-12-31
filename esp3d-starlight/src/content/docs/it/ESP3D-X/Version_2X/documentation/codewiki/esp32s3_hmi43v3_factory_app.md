---
title: "esp32s3_hmi43v3_factory_app — Applicazione Factory / di recupero"
---

# esp32s3_hmi43v3_factory_app — Applicazione Factory / di recupero

## Introduzione

`esp32s3_hmi43v3_factory_app` è un firmware di recupero autonomo per la
scheda ESP32-S3 HMI 4.3" v3. Occupa la partizione OTA `factory` e viene
eseguito quando il firmware principale della pulsantiera innesca un boot di
recupero tramite il comando software `[ESP444]FACTORY`. L'applicazione fornisce
un menu navigabile al touch che può avviare qualsiasi slot OTA, flashare un
nuovo firmware da una scheda SD e aggiornare la partizione delle risorse
dell'interfaccia, il tutto senza richiedere la connessione a un PC.

Questa scheda **non ha pulsanti fisici, encoder rotativo né buzzer**. Ogni
azione di navigazione viene eseguita tramite tre icone virtuali a schermo,
renderizzate in una barra di suggerimenti fissa nella parte inferiore del
display e gestite dal controller touch capacitivo FT5x06. Il codice driver
hardware per pulsanti, encoder e buzzer è preservato invariato dalle schede
sorelle (vedi [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md))
e non esegue alcuna operazione quando tutti i pin sono `GPIO_NUM_NC`.

---

## Panoramica del modulo

| Proprietà | Valore |
|---|---|
| MCU di destinazione | ESP32-S3 |
| Controller del display | RM68120, bus i80 a 16 bit (8080 parallelo) |
| Orientamento del pannello fisico | 480 × 272 orizzontale |
| Canvas logico (ruotato di 90° nell'involucro) | 272 × 480 verticale |
| Controller touch | FT5x06 (I2C) |
| Espansore IO | TCA9554 (I2C) — abilitazione retroilluminazione, reset touch |
| Pulsanti fisici | **Nessuno** (tutti `GPIO_NUM_NC`) |
| Encoder rotativo | **Nessuno** (tutti `GPIO_NUM_NC`) |
| Buzzer | **Nessuno** (`GPIO_NUM_NC`) |
| Interfaccia scheda SD | SPI (`SD_SPI_HOST`) |
| Ingresso in recovery | Solo trigger software (comando `[ESP444]FACTORY` del firmware principale) |
| Hook bootloader personalizzato | **Nessuno** — `ENABLE_CUSTOM_BOOT_LOADER` è disattivato |
| Autore del backup OTA | Firmware principale (`esp444.cpp`) |
| Funzione di debug snapshot | Opzionale (`ENABLE_SNAPSHOT`), trigger GPIO0 |

---

## Architettura

```mermaid
graph TD
    subgraph "Main Firmware (qualsiasi target)"
        ESP444["Comando FACTORY\n(esp444.cpp)"]
        BACKUP["Backup dell'otadata → 0xB000\n(esp_flash_write)"]
        SETBOOT["Imposta partizione di boot → factory\n(esp_ota_set_boot_partition)"]
    end

    subgraph "Partizione factory - esp32s3_hmi43v3_factory_app"
        APPMAIN["app_main()"]
        RESTORE["restore_otadata_from_backup()\nLegge 0xB000, riscrive 0x10000\nAzzera il settore di backup"]
        HW_INIT["Inizializzazione hardware\n(I2C → TCA9554 → RM68120 → GFX → Touch)"]
        MENU["Menu di recupero\ndraw_menu()"]
        INPUT["Ciclo di input\n(touch / encoder / pulsanti)"]

        subgraph "Actions"
            BOOT["action_boot_partition(label)\nesp_ota_set_boot_partition + riavvio"]
            FWFLASH["action_sd_update(label)\nSD → OTA API → riavvio"]
            RESFLASH["action_sd_update_res()\nSD → esp_partition_write → riavvio"]
        end
    end

    ESP444 --> BACKUP --> SETBOOT --> APPMAIN
    APPMAIN --> RESTORE
    RESTORE --> HW_INIT
    HW_INIT --> MENU
    MENU --> INPUT
    INPUT --> BOOT
    INPUT --> FWFLASH
    INPUT --> RESFLASH
```

---

## Riferimento dei componenti

```mermaid
graph LR
    subgraph "Sorgente app Factory  boards/esp32s3_hmi43v3/Factory/main/"
        MAIN["main.c\nRecovery menu, UI, actions"]
        GFX["gfx.c\nSimple graphics library"]
        RM68120C["rm68120.c\nRM68120 driver wrapper"]
        TOUCH["touch.c / touch.h\nFT5x06 polling driver"]
        BTN["buttons.c\nGPIO button driver - NC on this board"]
        ENC["encoder.c\nPCNT encoder driver - NC on this board"]
        BUZ["buzzer.c\nBit-bang buzzer - NC on this board"]
        SD["sdcard.c\nSPI SD mount/unmount"]
        LOG["factory_log.h\nCompile-time log gate"]
    end

    subgraph "Driver hardware condivisi"
        RM68120_DRV["disp_rm68120\nsee display_drivers_i80.md"]
        FT5X06_DRV["touch_ft5x06\nsee touch_drivers.md"]
        TCA9554_DRV["io_tca9554\nsee io_expander_drivers.md"]
        I2C_BUS["bus_i2c\nsee communication_bus_drivers.md"]
    end

    subgraph "Strumenti  Factory/tools/"
        FLASH_ALL["flash_all.py\n--recovery / --full / --fw"]
        FLASH_FACT["flash_factory.py\nFactory partition only"]
    end

    MAIN --> GFX
    MAIN --> RM68120C
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    GFX --> RM68120C
    RM68120C --> RM68120_DRV
    TOUCH --> FT5X06_DRV
    TOUCH --> I2C_BUS
    MAIN --> TCA9554_DRV
    MAIN --> I2C_BUS
```

### `main.c` — Core dell'applicazione di recupero

Il punto di ingresso e l'orchestratore. Responsabilità:

- Chiama `restore_otadata_from_backup()` prima di qualsiasi altra operazione.
- Inizializza le periferiche nell'ordine corretto: bus I2C → TCA9554 → RM68120 → GFX → pulsanti → encoder → touch → buzzer.
- Verifica la presenza di `esp3dfw.bin` / `ui_resources.bin` sulla scheda SD e costruisce il menu di conseguenza.
- Esegue il ciclo di input: clic dell'encoder, pulsanti fisici (no-op) ed eventi touch passano tutti da `dispatch_button()`.
- Esegue l'azione di menu selezionata su BTN_3 (pulsante OK virtuale).

Tipi e funzioni principali:

| Simbolo | Descrizione |
|---|---|
| `menu_item_t` | `{ label, action, color }` — una voce di menu |
| `restore_otadata_from_backup()` | Legge del backup in `0xB000`, riscrittura di `0x10000`, cancellazione del settore di backup |
| `boot_partition(label)` | Chiama `esp_ota_set_boot_partition` e poi `esp_restart` |
| `probe_sd_files()` | Monta la SD, verifica la presenza di `esp3dfw.bin` e `ui_resources.bin`, smonta |
| `draw_menu()` | Ridisegno completo dello schermo: intestazione, informazioni sulla partizione attiva, indicatori SD, tutte le voci, piè di pagina, barra dei suggerimenti |
| `draw_menu_item(index)` | Ridisegna una singola voce; disegna il riquadro di evidenziazione quando è selezionata |
| `menu_move(direction)` | Ruota l'indice di selezione e ridisegna le due voci interessate |
| `dispatch_button(btn)` | Instrada BTN_1→su, BTN_2→giù, BTN_3→esegui |
| `touch_hint_hit_test(x, y)` | Assegna un punto touch a BTN_1/2/3 usando i punti medi dei centri delle icone (non i terzi dello schermo) |
| `draw_button_hints()` | Disegna le tre icone circolari nella barra dei suggerimenti inferiore |
| `draw_button_hint_pressed(btn)` | Ricolora brevemente una icona per il feedback visivo della pressione touch |
| `show_status(msg, color)` | Scrive un messaggio nella zona del piè di pagina |
| `clear_status()` | Ripristina il piè di pagina predefinito "Power off to cancel" |
| `draw_progress(percent)` | Renderizza una barra di avanzamento e l'etichetta della percentuale durante il flash |
| `action_boot_partition(label)` | Avvia la partizione indicata; mostra un errore se non viene trovata |
| `action_sd_update(label)` | Flasha `esp3dfw.bin` nella partizione OTA indicata |
| `action_sd_update_res()` | Flasha `ui_resources.bin` nella partizione dati `ui_resources` |
| `snapshot_take()` | Debug: cattura il ridisegno a schermo intero sulla SD come file `.raw` |
| `snapshot_check()` | Interroga GPIO0 e chiama `snapshot_take()` alla pressione |

---

### `gfx.c` — Libreria grafica

Un livello di disegno minimale renderizzato in software che opera su una
**riga di scansione orizzontale** alla volta usando un array statico
`line_buf[SCREEN_WIDTH]`. Nessuna allocazione nell'heap; tutte le operazioni
scrivono in `line_buf` e inviano i dati tramite `gfx_flush()`.

**Codifica dei pixel**: ogni pixel è memorizzato in **RGB565 big-endian**
(convenzione SPI: `swapped = (color >> 8) | (color << 8)`). Il wrapper
`rm68120.c` esegue di nuovo lo scambio dei byte per tornare all'endianness
nativa prima di inviare i dati al controller del display. Questa convenzione è
condivisa dal `gfx.c` di ogni scheda; il wrapper del display specifico della
scheda deve annullare lo scambio.

| Funzione | Descrizione |
|---|---|
| `gfx_init()` | No-op; riserva spazio per l'espandibilità |
| `gfx_clear(color)` | Riempe lo schermo riga per riga |
| `gfx_hline(x, y, w, color)` | Linea orizzontale; ritaglia nei limiti dello schermo |
| `gfx_vline(x, y, h, color)` | Linea verticale; una chiamata a `gfx_flush()` per pixel |
| `gfx_rect(x, y, w, h, color)` | Contorno a quattro lati tramite quattro chiamate a linee |
| `gfx_fill_rect(x, y, w, h, color)` | Rettangolo pieno, riga per riga |
| `gfx_draw_char(x, y, c, fg, bg)` | Glifo bitmap 12×24 dalla tabella `font12x24` incorporata |
| `gfx_draw_string(x, y, str, fg, bg)` | Chiama `gfx_draw_char` per ogni carattere; si ferma al bordo dello schermo |
| `gfx_flush(x0,y0,x1,y1,data,count)` | **Interna**: chiama `rm68120_flush` e opzionalmente `snap_write` |
| `gfx_snapshot_begin(filepath)` | Apre il file `.raw`, scrive l'intestazione di 8 byte, pre-riempie di nero |
| `gfx_snapshot_end()` | Chiude il file `.raw` |
| `gfx_snapshot_is_capturing()` | Restituisce `true` finché un file di snapshot è aperto |
| `snap_write(...)` | Esegue lo scambio dei byte dei pixel big-endian per tornare alla rappresentazione nativa, si posiziona sull'offset del pixel e scrive |

---

### `rm68120.c` — Wrapper del driver del display RM68120

Avvolge il componente condiviso `disp_rm68120` (vedi
[display_drivers_i80.md](display_drivers_i80.md)) con la logica di
sincronizzazione richiesta dal modello di disegno sincrono dell'app di
fabbrica.

Il bus i80 del RM68120 usa **trasferimenti asincroni**:
`esp_lcd_panel_draw_bitmap()` mette il trasferimento in coda e restituisce
immediatamente; la callback ISR viene eseguita al termine. L'app di fabbrica
non deve sovrascrivere il buffer condiviso `scratch[]` finché il trasferimento
precedente non è completato.

**La sincronizzazione** usa un semaforo binario fornito in anticipo:

```
Init:             xSemaphoreGive(s_flush_done_sem)      ← pre-given; first flush proceeds immediately
rm68120_flush():
  1.              xSemaphoreTake(s_flush_done_sem)       ← block until previous done
  2.              byte-swap pixels into scratch[]
  3.              esp_lcd_panel_draw_bitmap(...)          ← queue new transfer
rm68120_flush_ready_cb() [ISR, IRAM_ATTR]:
                  xSemaphoreGiveFromISR(s_flush_done_sem) ← unblock next flush
```

Questo è l'equivalente, nell'app factory, del pattern orientato a LVGL del BSP
`i80_flush_ready_cb()` → `lv_display_flush_ready()` (vedi
[esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md)).

La catena di callback ISR:

```
ESP-LCD i80 transfer done
  → disp_rm68120_notify_flush_ready()   (internal, registered with esp-lcd)
    → rm68120_flush_ready_cb()          (factory app, passed as user_ctx)
      → xSemaphoreGiveFromISR()
```

**Byte-swap**: `gfx.c` produce RGB565 big-endian; il pannello i80 richiede l'endian
nativo. `rm68120_flush()` esegue l'un-swap in un buffer statico `scratch[SCREEN_WIDTH]`
(nessuna allocazione sull'heap) prima di chiamare `esp_lcd_panel_draw_bitmap()`. Il numero di pixel
viene limitato a `SCREEN_WIDTH` come protezione di sicurezza.

| Simbolo | Descrizione |
|---|---|
| `rm68120_init()` | Crea il semaforo (già dato in precedenza), chiama `disp_rm68120_configure()`, recupera l'handle del pannello |
| `rm68120_flush_ready_cb()` (IRAM_ATTR) | ISR: dà `s_flush_done_sem` con `portYIELD_FROM_ISR` |
| `rm68120_flush(x0,y0,x1,y1,data,len)` | Prende il semaforo, esegue il byte-swap in `scratch[]`, chiama `esp_lcd_panel_draw_bitmap()` |

---

### `touch.c` / `touch.h` — driver touch FT5x06

Wrapper sottile sul componente condiviso `touch_ft5x06` (vedi
[touch_drivers.md](touch_drivers.md)).

**Particolarità degne di nota per questa scheda**:

- I valori massimi x/y rilevati automaticamente dal FT5x06 sono **inaffidabili su questo hardware**.
  Vengono usati invece i valori `TOUCH_X_MAX` e `TOUCH_Y_MAX` impostati direttamente in `hw_config.h`.
- Il bus I2C è già attivo quando viene eseguita `touch_init()` (l'inizializzazione del TCA9554
  in `app_main()` lo attiva prima). `bus_i2c_init()` dentro `touch_init()` è idempotente e
  restituisce `ESP_OK` senza reinizializzare.
- Il pin di reset del touch passa attraverso l'expander IO TCA9554. La maschera
  `initial_output` del TCA9554 rilascia il reset prima che venga chiamato `touch_init()`, quindi
  il FT5x06 è già fuori dal reset quando il driver lo configura.

```c
typedef struct {
    bool     pressed;
    int16_t  x;   /* screen pixel column  (0 … SCREEN_WIDTH-1)  */
    int16_t  y;   /* screen pixel row     (0 … SCREEN_HEIGHT-1) */
} touch_point_t;
```

Mappatura delle coordinate applicata in `touch_read()`:

```
x_screen = data.x * SCREEN_WIDTH  / touch_ft5x06_get_x_max()
y_screen = data.y * SCREEN_HEIGHT / touch_ft5x06_get_y_max()
```

---

### `buttons.c` — driver dei pulsanti

Implementa `buttons_init()`, `button_is_pressed()` e `button_wait_press()`.
Su questa scheda tutti i pin dei pulsanti sono `GPIO_NUM_NC`; `buttons_init()` calcola una
maschera di pin a zero e termina senza toccare l'hardware GPIO.
`button_wait_press(100 ms)` viene chiamato a ogni iterazione del loop principale e restituisce sempre
`BTN_NONE`, quindi `dispatch_button` non esegue alcuna operazione. Il codice è mantenuto invariato
rispetto alle schede sorelle per motivi di portabilità.

L'helper `pin_bit()` converte un `gpio_num_t` a runtime usando
`GPIO_IS_VALID_GPIO()` per evitare un comportamento indefinito dovuto a uno
shift negativo su `GPIO_NUM_NC` (che vale `-1`).

---

### `buzzer.c` — Driver del buzzer

Buzzer a onda quadra bit-bang (2 700 Hz, 40 ms). Stessa tecnica del
`beep_short()` del bootloader personalizzato pibot_pendant_v1_0 (vedi
[pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)). Su questa
scheda `BUZZER_PIN` è `GPIO_NUM_NC`; sia `buzzer_init()` sia
`buzzer_beep_short()` controllano `GPIO_IS_VALID_GPIO(BUZZER_PIN)` e
restituiscono immediatamente.

---

### `encoder.c` — Driver dell'encoder rotativo

Decodificatore a quadratura basato su PCNT (100 scatti,
`PULSES_PER_DETENT = 4`, filtro anti-glitch 1 000 ns). Su questa scheda
`ENCODER_A_PIN` e `ENCODER_B_PIN` sono `GPIO_NUM_NC`; `encoder_init()` lo
rileva e restituisce `ESP_OK` senza toccare la periferica PCNT.
`encoder_read()` controlla `s_initialized` e restituisce sempre `0`. Nel loop
principale: CW → `menu_move(-1)` (su), CCW → `menu_move(+1)` (giù).

---

### `sdcard.c` — Driver della scheda SD

SD in modalità SPI tramite `esp_vfs_fat_sdspi_mount()` di ESP-IDF.

| Decisione di design | Dettaglio |
|---|---|
| Mount idempotente | la guardia `card != NULL` evita il doppio mount |
| Ciclo di vita del bus SPI | Inizializzato una sola volta (guardia `spi_bus_inited`); **mai liberato** sullo smontaggio — la liberazione può interferire con lo SPI del TFT; riutilizzato al nuovo mount |
| Punto di mount | `/sdcard` |
| File aperti max | 4 |
| Formattazione in caso di errore | `false` — l'app di fabbrica non formatta mai una scheda |

---

### `factory_log.h` — Gate del log

Gate del livello di log a tempo di compilazione, indipendente da `sdkconfig`:

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` è impostato da `ENABLE_FACTORY_DEBUG_LOG` in
`Factory/CMakeLists.txt`. Gli avvisi e gli errori (`ESP_LOGW` / `ESP_LOGE`) sono
sempre attivi a prescindere da questa condizione.

`factory_log_silence_sd_stack()` silenzia a runtime otto tag di log dei driver
SD/FAT di ESP-IDF (`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`,
`fatfs`, `sdspi`, `sd_diskio`). Questo è necessario nelle build di debug in cui la soglia
massima dei log di sdkconfig è alzata a `INFO`: senza di essa lo stack SD inonda la UART
di messaggi interni che non sono utili per il debug dell'app factory.

---

## Sistema display

```mermaid
flowchart TD
    APP["main.c\ndraw_menu / draw_progress / draw_flashing_screen"]
    GFX["gfx.c\ngfx_hline / gfx_fill_rect / gfx_draw_string\nbig-endian RGB565 in line_buf"]
    RM["rm68120.c  rm68120_flush()\n1. xSemaphoreTake\n2. byte-swap big-endian → native in scratch[]\n3. esp_lcd_panel_draw_bitmap()"]
    ISR["rm68120_flush_ready_cb()  ISR\nxSemaphoreGiveFromISR"]
    DRV["disp_rm68120 component\n(display_drivers_i80)"]
    HW["RM68120 Panel\n16-bit i80 parallel bus\nnative RGB565"]

    APP --> GFX
    GFX -->|"gfx_flush()"| RM
    RM --> DRV
    DRV --> HW
    HW -->|"interruzione di fine transfer"| DRV
    DRV -->|"disp_rm68120_notify_flush_ready()"| ISR
    ISR -->|"give del semaphore"| RM
```

### Convenzione endian dei pixel

```
gfx.c layer     big-endian     (color >> 8) | (color << 8)
rm68120.c        un-swap        (v >> 8) | (v << 8)  into scratch[]
Panel            native RGB565  transmitted on i80 bus
```

### Risoluzione fisica vs. logica

Il pannello RM68120 è fisicamente 480 × 272 (landscape). L'involucro della pulsantiera
lo monta ruotato di 90°, quindi il canvas logico dell'app di fabbrica è **largo 272 ×
alto 480** (portrait). Tutte le costanti di layout (`SCREEN_WIDTH`, `SCREEN_HEIGHT`,
`MENU_START_Y`, ecc.) in `hw_config.h` riflettono le dimensioni **logiche** portrait.
Il driver RM68120 è configurato con
`DISP_RM68120_ORIENTATION_LANDSCAPE`, che gestisce la rotazione fisica.

---

## Sistema di input

Questa scheda è **solo touch**. Le tre icone di navigazione virtuali renderizzate nella
barra di suggerimento in basso funzionano come BTN_1 (▲ su), BTN_2 (▼ giù) e BTN_3 (✔ conferma).

```mermaid
flowchart LR
    TC["FT5x06\nI2C via shared bus"]
    TR["touch_read()\nrescale → screen pixels"]
    EDGE{"leading edge?\ntouch_was_pressed flag"}
    HT["touch_hint_hit_test(x, y)\nBTN_1 / BTN_2 / BTN_3 / BTN_NONE"]
    FB["Visual feedback\ndraw_button_hint_pressed(vbtn)\n80 ms delay\ndraw_button_hints()"]
    DB["dispatch_button(vbtn)\nBTN_1 → menu_move(-1)\nBTN_2 → menu_move(+1)\nBTN_3 → execute_selected_action()"]

    TC --> TR --> EDGE
    EDGE -->|"nuova pressione"| HT --> FB --> DB
    EDGE -->|"tenuto premuto / rilasciato"| TC
```

### Test di individuazione del tocco

Tre centri delle icone si trovano a posizioni orizzontali fisse:

```
BTN_HINT_CX1 = SCREEN_WIDTH/2 - 100    ▲  Up
BTN_HINT_CX2 = SCREEN_WIDTH/2          ▼  Down
BTN_HINT_CX3 = SCREEN_WIDTH/2 + 100    ✔  OK / Select
```

Le zone di tocco usano i **punti medi tra i centri delle icone**, non i terzi della larghezza dello schermo.
Su un canvas largo 272 px le icone occupano approssimativamente i 200 px centrali; una
suddivisione in terzi assegnerebbe zone errate a BTN_1 e BTN_3.

```
x < (CX1+CX2)/2   →  BTN_1
x < (CX2+CX3)/2   →  BTN_2
x ≥ (CX2+CX3)/2   →  BTN_3
```

Un flag `touch_was_pressed` impedisce l'attivazione ripetuta durante un tocco prolungato;
`dispatch_button` viene attivato solo sul **fronte di salita** di ogni pressione.

---

## Accesso alla recovery e backup / ripristino OTA

### Confronto dei percorsi di accesso

| Schede con pulsanti fisici | esp32s3_hmi43v3 |
|---|---|
| Il bootloader personalizzato (`hooks.c`) esegue il backup e cancella otadata all'avvio quando il pulsante è tenuto premuto | Nessun bootloader personalizzato |
| La partizione di recovery si avvia quando otadata viene cancellata | Recovery attivata dal comando `[ESP444]FACTORY` del firmware principale |
| Backup scritto dal bootloader (`esp_rom_spiflash_write`) | Backup scritto dal firmware principale (`esp444.cpp`, `esp_flash_write`) |

Vedi [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) per
i dettagli sul backup lato bootloader.

### Struttura del settore di backup (offset flash `0xB000`, settore da 4 KB)

```
Offset  Size  Content
0x00    32    entry1 — first OTA data record
0x20    32    entry2 — second OTA data record
0x40     4    magic  — 0xAA55AA55 (confirms valid backup)
0x44    …    0xFF padding
```

Il settore di backup si trova tra la fine del bootloader e la tabella delle
partizioni (`0xC000`), che è uno spazio privo di partizioni in tutti i layout di
flash supportati.

### Flusso di `restore_otadata_from_backup()`

```mermaid
flowchart TD
    A["Leggi il magic da 0xB040"]
    B{magic == 0xAA55AA55?}
    C["No backup found\nreturn false"]
    D["Read entry1 from 0xB000\nRead entry2 from 0xB020"]
    E{"Both entries\nall 0xFF?"}
    F["otadata vuoto - salta il ripristino"]
    G["Erase otadata sector 0x10000\nErase otadata sector 0x11000"]
    H["Write entry1 → 0x10000\nWrite entry2 → 0x11000"]
    I["Erase backup sector 0xB000\n(prevents re-restore on next boot)"]
    J["return true"]

    A --> B
    B -->|No| C
    B -->|Sì| D --> E
    E -->|Sì| F --> I
    E -->|No| G --> H --> I
    I --> J
```

> **Requisito sdkconfig**: il sdkconfig factory deve impostare
> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. `esp_flash_erase_region(NULL,
> 0xB000, …)` prende di mira un indirizzo inferiore alla prima partizione; ESP-IDF
> interrompe l'esecuzione per impostazione predefinita per tali indirizzi. Questo è
> intenzionale — l'app factory è uno strumento di recupero privilegiato che gestisce
> la flash direttamente.

---

## Menu di recupero

```mermaid
stateDiagram-v2
    [*] --> DrawMenu : app_main() completata
    DrawMenu --> Idle : draw_menu() - rendering a schermo intero

    state Idle {
        [*] --> WaitInput
        WaitInput --> MoveUp   : BTN_1 o encoder in senso orario
        WaitInput --> MoveDown : BTN_2 o encoder in senso antiorario
        WaitInput --> Execute  : BTN_3
        MoveUp   --> WaitInput : menu_move(-1) + ridisegno di due voci
        MoveDown --> WaitInput : menu_move(+1) + ridisegno di due voci
    }

    Execute --> BootPartition  : "Boot app0/app1" selezionato
    Execute --> FlashFirmware  : "SD → app0/app1" selezionato
    Execute --> FlashResources : "SD → resources" selezionato

    BootPartition  --> [*]      : esp_restart()
    FlashFirmware  --> [*]      : successo → esp_restart() dopo 2 s
    FlashFirmware  --> DrawMenu : errore → ritardo di 3 s, ridisegno
    FlashResources --> [*]      : successo → esp_restart() dopo 2 s
    FlashResources --> DrawMenu : errore → ritardo di 3 s, ridisegno
```

### Voci del menu

Le voci vengono create dinamicamente all'avvio in base alle partizioni rilevate e al
contenuto della SD:

| Etichetta | Enum azione | Colore | Condizione |
|---|---|---|---|
| Avvia app0 | `MENU_ACTION_BOOT_APP0` | Bianco | Sempre |
| Avvia app1 | `MENU_ACTION_BOOT_APP1` | Bianco | Solo se esiste la partizione `app1` |
| SD → app0 | `MENU_ACTION_SD_UPDATE_APP0` | Verde | Sempre (SD rilevata a runtime) |
| SD → app1 | `MENU_ACTION_SD_UPDATE_APP1` | Verde | Solo se esiste la partizione `app1` |
| SD → risorse | `MENU_ACTION_SD_UPDATE_RES` | Ciano | Sempre |

La voce selezionata è evidenziata con un riquadro blu scuro (`MENU_HIGHLIGHT`) e un
testo blu brillante (`MENU_HIGHLIGHT_TXT`). Tutte le altre voci usano il `color`
assegnato.

### Layout della schermata (tela logica 272 × 480 in orientamento verticale)

```
┌──────────────────────────────────────────┐  y=0
│  Recovery vX.Y.Z              (header)   │  y=13
├──────────────────────────────────────────┤  y=40
│  Active: app0 (default)  SD: FW RES      │  y=45–68
├──────────────────────────────────────────┤  y=88
│  ┌──────────────────────────────────┐    │  MENU_START_Y=94
│  │  Boot app0    ← selected, blue  │    │  MENU_ITEM_H=34
│  ├──────────────────────────────────┤    │
│  │  SD → app0                      │    │
│  ├──────────────────────────────────┤    │
│  │  SD → resources                 │    │
│  └──────────────────────────────────┘    │
├──────────────────────────────────────────┤  STATUS_Y
│  Power off to cancel  (or status msg)    │  footer zone
├──────────────────────────────────────────┤  BTN_HINT_BASE_Y
│   (▲ BTN_1)  (▼ BTN_2)  (✔ BTN_3)      │  hint bar (BTN_HINT_H px)
└──────────────────────────────────────────┘  SCREEN_HEIGHT=480
     CX1=36      CX2=136     CX3=236        (SCREEN_WIDTH=272)
```

---

## Operazioni di flash

### Flash del firmware — `action_sd_update(label)`

```mermaid
sequenceDiagram
    participant APP as app_main
    participant SD  as sdcard
    participant OTA as ESP-IDF OTA API
    participant GFX as gfx / rm68120

    APP->>SD:  sdcard_mount()
    SD-->>APP: ESP_OK
    APP->>SD:  fopen("/sdcard/esp3dfw.bin")
    APP->>GFX: draw_flashing_screen()
    APP->>OTA: esp_ota_begin(update_part, fw_size, &handle)
    loop legge blocchi da 1 KB fino a EOF
        APP->>SD:  fread(buf, 1, 1024, fw_file)
        APP->>OTA: esp_ota_write(handle, buf, read_len)
        APP->>GFX: draw_progress(percent)
    end
    APP->>OTA: esp_ota_end(handle)
    APP->>OTA: esp_ota_set_boot_partition(update_part)
    APP->>SD:  rename("esp3dfw.bin" → "esp3dfw.ok")
    APP->>SD:  sdcard_unmount()
    APP->>GFX: draw_result(true, "Success! Rebooting...")
    APP->>APP: vTaskDelay(2 s) → esp_restart()
```

In caso di errore, l'handle OTA viene annullato tramite `esp_ota_abort()`, il file viene rinominato
in `esp3dfw.bad` e il menu viene ridisegnato dopo un ritardo di 3 s.

### Flash delle risorse — `action_sd_update_res()`

Utilizza `esp_partition_erase_range()` + `esp_partition_write()` invece dell'API OTA
(la partizione `ui_resources` ha tipo `DATA`, non `APP`).

| Passo | Dettaglio |
|---|---|
| Individuazione della partizione | `esp_partition_find_first(TYPE_DATA, ANY, "ui_resources")` |
| Verifica della variante | I primi 16 byte vengono letti e registrati nel log: magic `ESP3` + stringa di variante di 12 caratteri |
| Cancellazione | `esp_partition_erase_range(res_part, 0, res_part->size)` |
| Scrittura | `esp_partition_write(res_part, offset, buf, len)` in blocchi da 1 KB |
| Rinomina in caso di successo | `ui_resources.bin` → `ui_resources.ok` |
| Rinomina in caso di errore | `ui_resources.bin` → `ui_resources.bad` |

---

## Sistema di snapshot (Debug, `ENABLE_SNAPSHOT`)

Se compilato, GPIO0 (il pulsante BOOT integrato sulla scheda) funge da innesco per lo snapshot.
`snapshot_check()` viene interrogato all'inizio di ogni iterazione del main loop e durante
gli aggiornamenti di avanzamento del flash.

```mermaid
flowchart TD
    POLL["snapshot_check()\ncalled in main loop + during flash"]
    GPIO{"GPIO0 == 0?"}
    DEB["vTaskDelay(50 ms) + nuovo controllo"]
    STILL{"ancora 0?"}
    MOUNT["sdcard_mount()"]
    NUM["snap_find_next_number()\nscans /sdcard/snap000.raw … snap999.raw"]
    OPEN["gfx_snapshot_begin('/sdcard/snapNNN.raw')\nwrite 8-byte header + pre-fill black"]
    REDRAW["Full screen redraw\ndraw_menu()  OR  draw_flashing_screen + draw_progress()"]
    CLOSE["gfx_snapshot_end()\nfclose + increment counter"]
    WAIT["Attende il rilascio di GPIO0 + debounce di 50 ms"]

    POLL --> GPIO
    GPIO -->|No| POLL
    GPIO -->|Sì| DEB --> STILL
    STILL -->|No| POLL
    STILL -->|Sì| MOUNT --> NUM --> OPEN --> REDRAW --> CLOSE --> WAIT --> POLL
```

### Formato del file grezzo

```
Offset   Size      Content
0        4 bytes   uint32_t width  (little-endian) = SCREEN_WIDTH
4        4 bytes   uint32_t height (little-endian) = SCREEN_HEIGHT
8        W×H×2     Native RGB565 pixels, row-major
```

Dimensione totale per 272 × 480: `8 + 272 × 480 × 2 = 261,128 bytes`.

`snap_write()` converte dal big-endian (convenzione SPI usata da `gfx.c`) all'endianness nativa prima della scrittura, quindi il file contiene RGB565 reale decodificabile senza ulteriori elaborazioni.

Consulta [docs/Factory/Snapshot system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) per la documentazione completa della pipeline degli snapshot.

---

## Sequenza di inizializzazione

```mermaid
flowchart TD
    START["app_main()"]
    SILENCE["factory_log_silence_sd_stack()"]
    RESTORE["restore_otadata_from_backup()"]
    I2C["bus_i2c_init(TOUCH_I2C_PORT_IDX, SDA, SCL, freq)"]
    TCA["io_tca9554_configure()\ndirection_mask + initial_output\n→ retroilluminazione ON, RST del touch rilasciata"]
    DISP["rm68120_init()\ncrea semaphore → disp_rm68120_configure()\n→ recupera l'handle del pannello"]
    GFX["gfx_init()  (no-op)"]
    BTN["buttons_init()  - no-op (tutti i pin NC)"]
    ENC["encoder_init()  - no-op (tutti i pin NC)"]
    TOUCH["touch_init()\nbus_i2c_init (idempotente) → touch_ft5x06_configure()"]
    BUZ["buzzer_init()   - no-op (pin NC)"]
    PART["Rileva la partizione app1\n(esp_partition_find_first)"]
    PROBE["probe_sd_files()\nMonta SD, controlla esp3dfw.bin + ui_resources.bin"]
    BUILD["Costruisci menu_items[]"]
    MENU["draw_menu()"]
    SNAP["(ENABLE_SNAPSHOT)\ngpio_config(GPIO_NUM_0)"]
    LOOP["Loop principale di input"]

    START --> SILENCE --> RESTORE --> I2C --> TCA --> DISP --> GFX
    GFX --> BTN --> ENC --> TOUCH --> BUZ --> PART --> PROBE --> BUILD --> MENU --> SNAP --> LOOP
```

> **Vincolo di ordine**: TCA9554 deve essere inizializzato prima di `rm68120_init()`
> (l'abilitazione della retroilluminazione si trova nel registro `initial_output` dell'expander) e prima di
> `touch_init()` (il reset del touch passa anch'esso dall'expander). Il bus I2C condiviso deve quindi essere attivo prima di entrambi.

---

## Strumenti di flash

### `flash_all.py`

Strumento di flash multi-modalità che usa `esptool` tramite subprocess Python.

| Modalità | File flashati | Caso d'uso |
|---|---|---|
| `--recovery` | bootloader + partizioni + factory | Provisioning iniziale della scheda |
| `--full --fw <bin>` | bootloader + partizioni + factory + firmware | Configurazione completa della factory |
| `--fw <bin>` | solo firmware (app0 a `0x20000`) | Iterazioni di sviluppo |

Tutte le modalità:
- Rilevamento automatico della porta seriale dai descriptor `CP210x`, `CH340`, `CH910`, `FTDI` o `USB Serial`; in alternativa usa la prima porta disponibile.
- Rilevamento automatico dell'offset della partizione factory da `partitions*.csv` (in alternativa usa `0x7A0000`).
- Per predefinito i file provengono dalla sottodirectory `installer/`.
- Offset fissi: bootloader `0x1000`, tabella delle partizioni `0xC000`, app0 `0x20000`.

### `flash_factory.py`

Strumento a scopo unico per flashare solo la partizione factory, utile quando si itera sull'app di recovery senza dover flashare di nuovo il bootloader o il firmware.

- Rileva automaticamente l'offset factory dal CSV delle partizioni (stessa logica di ricerca nel CSV di `flash_all.py`).
- `--offset` sovrascrive il rilevamento automatico.
- Usa per predefinito `installer/factory.bin`.
- `--port`, `--baud`, `--bin` sovrascrivono i valori predefiniti del rilevamento automatico.

---

## Differenze principali rispetto alle altre factory app

| Funzionalità | **esp32s3_hmi43v3** | pibot_pendant_v1_0 | esp32_3248s035r |
|---|---|---|---|
| Bus del display | i80 parallelo a 16 bit (RM68120) | SPI (ILI9341) | SPI (ST7796) |
| File del driver del display | `rm68120.c` | `ili9341.c` | `st7796.c` |
| Sincronizzazione del flush | Semaphore binario — i80 asincrono | SPI sincrono | SPI sincrono |
| Controller del touch | FT5x06 (I2C, capacitivo) | XPT2046 (SPI, resistivo) | XPT2046 (SPI, resistivo) |
| Massimo x/y del touch | **Fisso** (il rilevamento automatico restituisce valori errati) | Letto dal chip | Calibrato |
| Expander IO | TCA9554 — retroilluminazione + RST del touch | Nessuno | Nessuno |
| Pulsanti fisici | **Nessuno** (tutti `GPIO_NUM_NC`) | 3 × GPIO | 3 × GPIO |
| Encoder rotativo | **Nessuno** (tutti `GPIO_NUM_NC`) | Encoder PCNT | Encoder PCNT |
| Buzzer | **Nessuno** (`GPIO_NUM_NC`) | GPIO bit-bang | GPIO bit-bang |
| Bootloader personalizzato | **No** | Sì — esegue il backup e cancella otadata | Sì |
| Ingresso in recovery | Solo software `[ESP444]FACTORY` | Tieni premuto il pulsante all'avvio | Tieni premuto il pulsante all'avvio |
| Autore del backup OTA | Firmware principale (`esp444.cpp`) | Bootloader personalizzato (`hooks.c`) | Bootloader personalizzato (`hooks.c`) |

---

## Documentazione correlata

| Documento | Rilevanza |
|---|---|
| [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) | BSP `board_init.c` — stesso stack RM68120 + FT5x06 + TCA9554 usato dal firmware principale |
| [esp32s3_hmi43v3_build.md](esp32s3_hmi43v3_build_scripts.md) | Script di build della variante per questa scheda |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Implementazione sorella con pulsanti fisici, encoder, buzzer e bootloader personalizzato |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Hook del bootloader personalizzato che esegue il backup di otadata che questa scheda omette |
| [display_drivers_i80.md](display_drivers_i80.md) | Componente condiviso `disp_rm68120` avvolto da `rm68120.c` |
| [touch_drivers.md](touch_drivers.md) | Componente condiviso `touch_ft5x06` avvolto da `touch.c` |
| [io_expander_drivers.md](io_expanders.md) | Componente `io_tca9554` usato per l'abilitazione della retroilluminazione e il reset del touch |
| [docs/Factory/factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) | Progettazione generale della factory app; pattern condivisi tra tutte le schede |
| [docs/Factory/Snapshot system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) | Riferimento della pipeline di acquisizione degli snapshot |
| [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architettura dei driver SPI vs. paralleli RGB/i80; matematica di rotazione e orientamento |
