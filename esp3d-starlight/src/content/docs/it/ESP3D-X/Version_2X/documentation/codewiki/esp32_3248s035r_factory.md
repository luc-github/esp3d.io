---
title: "esp32_3248s035r_factory"
---

# esp32_3248s035r_factory

## Panoramica

Il modulo `esp32_3248s035r_factory` è l'**applicazione della partizione factory/recovery** per la scheda ESP32-3248S035R, una scheda con display 3,5″ 320×480 e **touchscreen resistivo XPT2046** (il suffisso `-r` la distingue dalla variante capacitiva `-c`). Esegue come un'applicazione C ESP-IDF indipendente e autonoma, senza dipendenza da LVGL, occupando lo slot OTA `factory` nella memoria flash e fornendo un menu di recovery navigabile tramite touch.

L'applicazione di recovery viene avviata esclusivamente tramite un **trigger software** dal firmware principale (comando `[ESP444]FACTORY`). A differenza della scheda [pibot_pendant_v1_0](pibot_pendant_v1_0_factory_app.md), l'ESP32-3248S035R **non ha alcun pulsante fisico premuto all'avvio**, quindi non è presente un hook del bootloader personalizzato. Il firmware principale esegue il backup di `otadata` prima di cambiare partizione e l'applicazione factory lo ripristina all'avvio.

Le sue quattro responsabilità principali sono:

1. **Ripristinare il puntatore OTA** all'avvio, così il riavvio dalla recovery riporta sempre alla partizione dell'applicazione corretta.
2. **Flashare il firmware** (`esp3dfw.bin`) dalla scheda SD in `app0` o `app1`.
3. **Flashare le risorse dell'interfaccia** (`ui_resources.bin`) dalla scheda SD nella partizione `ui_resources`.
4. **Selezione della partizione di avvio** — cambio manuale tra `app0` e `app1`.

---

## Architettura

```mermaid
graph TD
    subgraph "Layout della memoria flash ESP32"
        BL["Bootloader\n0x1000"]
        PT["Partition Table\n0xC000"]
        BACKUP["OTA Backup Sector\n0xB000"]
        OTA["otadata\n0x10000"]
        FACTORY["factory partition\n(this app)"]
        APP0["app0"]
        APP1["app1 (facoltativa)"]
        UIRES["ui_resources"]
    end

    subgraph "Applicazione esp32_3248s035r_factory"
        MAIN["main.c\napp_main()"]
        GFX["gfx.c\nMinimal Graphics"]
        ST7796["st7796.c\nDriver SPI TFT"]
        TOUCH["touch.c\nDriver XPT2046"]
        BTN["buttons.c\nPulsanti GPIO"]
        ENC["encoder.c\nEncoder PCNT"]
        BUZ["buzzer.c\nBuzzer bit-bang"]
        SD["sdcard.c\nMontaggio SD SPI"]
        LOG["factory_log.h\nControllo del debug"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    GFX --> ST7796

    MAIN -->|"ripristina otadata"| BACKUP
    MAIN -->|"scrivi firmware"| APP0
    MAIN -->|"scrivi firmware"| APP1
    MAIN -->|"scrivi risorse"| UIRES
    MAIN -->|"imposta partizione di avvio"| OTA
```

### Decisioni architetturali principali

| Decisione | Motivazione |
|---|---|
| Nessuna dipendenza da LVGL | Il recovery deve avviarsi anche se il firmware principale o la partizione `ui_resources` è corrotta. L'indipendenza completa è obbligatoria. |
| Bus SPI condiviso (display + touch) | Su questa scheda lo XPT2046 è collegato allo stesso bus SPI hardware dello ST7796, usando il proprio pin CS. Il driver di fabbrica replica esattamente il cablaggio del firmware principale. |
| Tutti i pin periferici usano `GPIO_NUM_NC` come valore predefinito | I percorsi di codice per pulsanti, encoder e buzzer sono identici a pibot_pendant_v1_0. Le protezioni basate su `GPIO_IS_VALID_GPIO()` rendono quei sottosistemi operazioni nulle silenziose, senza intasare il codice di `#ifdef`. |
| Settore di backup dei dati OTA a `0xB000` | Sotto la tabella delle partizioni (0xC000), allineato a 4 KB, senza sovrapposizioni di partizioni. Richiede `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` perché ESP-IDF rifiuta le scritture sotto la tabella delle partizioni per impostazione predefinita. |
| Navigazione solo touch | I pulsanti virtuali Su/Giù/OK sono disegnati in fondo allo schermo; `touch_hint_hit_test()` associa le colonne di tocco a tutta la larghezza agli ID dei pulsanti, rendendoli facili da toccare sul display piccolo. |

---

## Grafico delle dipendenze tra i componenti

```mermaid
graph LR
    subgraph "Livello applicazione"
        MAIN["main.c"]
    end

    subgraph "Livello UI"
        GFX["gfx.c\nPrimitive di disegno\nIstantanea"]
        ST7796["st7796.c\nDriver SPI ST7796\nControllo retroilluminazione"]
        FONT["font11x21\n(bitmap incorporato)"]
    end

    subgraph "Livello input"
        TOUCH["touch.c\nPolling XPT2046\n(SPI condiviso)"]
        BTN["buttons.c\nGPIO + debounce\n(NC su questa scheda)"]
        ENC["encoder.c\nQuadratura PCNT\n(NC su questa scheda)"]
    end

    subgraph "Livello periferiche"
        BUZ["buzzer.c\nOnda quadra bit-bang\n(NC su questa scheda)"]
        SD["sdcard.c\nVFS FAT / SPI"]
    end

    subgraph "Support"
        LOG["factory_log.h\nGate dei log in fase di compilazione"]
        HW["hw_config.h\nCostanti pin e calibrazione"]
    end

    subgraph "Servizi ESP-IDF"
        OTA_API["esp_ota_ops\nesp_partition\nesp_flash"]
        SPI["driver spi_master"]
        GPIO["driver gpio"]
        PCNT["driver pulse_cnt"]
        VFS["esp_vfs_fat / sdmmc"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    MAIN --> OTA_API

    GFX --> ST7796
    GFX --> FONT

    ST7796 --> SPI
    ST7796 --> GPIO
    ST7796 --> HW

    TOUCH --> SPI
    TOUCH --> HW

    BTN --> GPIO
    BTN --> HW

    ENC --> PCNT
    ENC --> GPIO
    ENC --> HW

    BUZ --> GPIO
    BUZ --> HW

    SD --> VFS
    SD --> SPI
    SD --> HW
```

---

## Struttura dei file

```
boards/esp32_3248s035r/Factory/main/
├── main.c            ← Recovery menu, OTA logic, input dispatch
├── st7796.c          ← ST7796 SPI display driver (standalone, no esp_lcd)
├── gfx.c             ← Minimal graphics: fill, lines, text, snapshot
├── touch.c           ← XPT2046 resistive touch (shared SPI bus)
├── touch.h           ← touch_point_t struct, API declarations
├── buttons.c         ← GPIO button driver with debounce
├── encoder.c         ← PCNT-based rotary encoder
├── buzzer.c          ← Bit-bang buzzer (short feedback beep)
├── sdcard.c          ← SPI SD card VFS FAT mount/unmount
└── factory_log.h     ← Compile-time debug log gate (FACTORY_LOGD)
```

---

## Componenti del modulo

### `main.c` — Applicazione di recupero

L'applicazione di primo livello. Coordina la sequenza di avvio, costruisce il menu, gestisce il ciclo principale di input e implementa tutte le operazioni di flash.

#### Sequenza di avvio

```mermaid
flowchart TD
    START(["app_main()"])
    SIL["factory_log_silence_sd_stack()\nDisattiva i tag di log SD/FAT a runtime"]
    RESTORE["restore_otadata_from_backup()\nVerifica il magic a 0xB000+0x40"]
    DISP["st7796_init()\nst7796_backlight(true)"]
    INPUTS["buttons_init()\nencoder_init()\ntouch_init()\nbuzzer_init()"]
    PROBE_PART["Rileva la tabella delle partizioni\n(flag has_app1)"]
    PROBE_SD["probe_sd_files()\nMonta SD, controlla esp3dfw.bin\ne ui_resources.bin"]
    BUILD_MENU["Costruisci menu_items[]\nDisegna il menu iniziale"]
    SNAP_GPIO["Solo ENABLE_SNAPSHOT:\nConfigura GPIO0 come trigger dello snapshot"]
    LOOP(["Loop principale di input"])

    START --> SIL --> RESTORE --> DISP --> INPUTS --> PROBE_PART --> PROBE_SD --> BUILD_MENU --> SNAP_GPIO --> LOOP
```

**Ripristino dei dati OTA** (`restore_otadata_from_backup`): legge la parola magica `0xAA55AA55` dall'offset `+0x40` all'interno del settore di backup a `0xB000`. Se la trova, copia le due voci `otadata` di 32 byte di nuovo in `0x10000` (cancellando prima quei settori), quindi cancella il settore di backup. Questo avviene prima dell'inizializzazione del display: anche un guasto del display dopo il ripristino lascia il flash in uno stato coerente.

#### Sistema del menu

Il menu è un array statico di struct `menu_item_t` costruito all'avvio. Le voci vengono aggiunte condizionalmente in base alla mappa delle partizioni e al contenuto della scheda SD rilevati all'avvio:

| Voce del menu | Condizione | Azione |
|---|---|---|
| Boot app0 | sempre | `MENU_ACTION_BOOT_APP0` |
| Boot app1 | partizione `app1` presente nel flash | `MENU_ACTION_BOOT_APP1` |
| SD → app0 | sempre | `MENU_ACTION_SD_UPDATE_APP0` |
| SD → app1 | partizione `app1` presente nel flash | `MENU_ACTION_SD_UPDATE_APP1` |
| SD → risorse | sempre | `MENU_ACTION_SD_UPDATE_RES` |

La navigazione chiama `menu_move(±1)`, che riparte dall'inizio quando raggiunge i confini della lista. La voce selezionata viene evidenziata con un riquadro blu (`MENU_HIGHLIGHT`) e testo blu brillante (`MENU_HIGHLIGHT_TXT`). Gli indicatori dei file SD (`FW` / `RES`) appaiono nella zona dell'intestazione.

#### Smistamento dell'input

Tutte e tre le sorgenti di input convergono in una singola chiamata a `dispatch_button()`:

```mermaid
flowchart LR
    BUTTONS["button_wait_press(100ms)\n(no-op: pin NC)"] --> DISPATCH
    ENCODER["encoder_read()\n(no-op: pin NC)"] -->|"enc>0 → BTN_1\nenc<0 → BTN_2"| DISPATCH
    TOUCH["touch_read()\n+ touch_hint_hit_test()"] --> DISPATCH

    DISPATCH["dispatch_button(btn_id)"]
    DISPATCH -->|"BTN_1"| UP["menu_move(-1)\nSu"]
    DISPATCH -->|"BTN_2"| DOWN["menu_move(+1)\nGiù"]
    DISPATCH -->|"BTN_3"| EXEC["execute_selected_action()"]
```

**Feedback touch**: al tocco, `draw_button_hint_pressed(vbtn)` ricolora il cerchio in viola, `buzzer_beep_short()` fornisce un feedback udibile (qui non fa nulla), un ritardo di 80 ms concede un tempo di permanenza visivo, poi `draw_button_hints()` ridisegna la barra nei colori normali prima che `dispatch_button()` esegua l'azione.

#### Macchina a stati del flash del firmware

```mermaid
stateDiagram-v2
    [*] --> Mount: action_sd_update(label)
    Mount --> OpenFile: sdcard_mount() OK
    Mount --> ErrorSD: Montaggio non riuscito
    OpenFile --> ValidateSize: fopen /sdcard/esp3dfw.bin
    OpenFile --> ErrorNoFile: File non trovato
    ValidateSize --> DrawFlashing: 0 < size ≤ partition.size
    ValidateSize --> ErrorSize: Dimensione non valida
    DrawFlashing --> OtaBegin: draw_flashing_screen()
    OtaBegin --> WriteLoop: esp_ota_begin()
    OtaBegin --> ErrorOta: begin non riuscito
    WriteLoop --> WriteLoop: fread(1024B) → esp_ota_write\ndraw_progress(%)
    WriteLoop --> OtaEnd: written == fw_size
    WriteLoop --> ErrorWrite: Errore I/O
    OtaEnd --> SetBoot: esp_ota_end()
    SetBoot --> Rename: set_boot_partition()\nrename → esp3dfw.ok
    Rename --> Reboot: vTaskDelay(2s)\nesp_restart()
    ErrorSD --> [*]: show_status rosso
    ErrorNoFile --> [*]: show_status rosso
    ErrorSize --> [*]: show_status rosso
    ErrorOta --> [*]: show_status rosso
    ErrorWrite --> AbortOta: esp_ota_abort()\nrinomina → esp3dfw.bad
    AbortOta --> [*]: draw_menu()
```

Il flash delle risorse (`action_sd_update_res`) segue lo stesso schema usando `esp_partition_erase_range` + `esp_partition_write` invece dell'API OTA, puntando alla partizione dati `ui_resources` per nome. Entrambe le operazioni rinominano il file sorgente sulla scheda SD al termine: `.bin` → `.ok` (successo) oppure `.bin` → `.bad` (fallimento).

#### Layout dello schermo (320×480 in verticale)

```
┌──────────────────────────────────────┐  y=0
│  ╔══════════════════════════════╗    │
│  ║    Recovery vX.Y.Z          ║    │  title at y=13
│  ╚══════════════════════════════╝    │
│  ─────────────────────────────────  │  y=40
│  Active: app0                        │  y=53
│  SD: FW  RES                         │  y=81
│  ─────────────────────────────────  │  y=104
│                                      │
│  ┌──────────────────────────────┐   │  MENU_START_Y=111
│  │ ▶  Boot app0                 │   │  item height=40px
│  └──────────────────────────────┘   │
│     SD -> app0                       │
│     SD -> resources                  │
│  ─────────────────────────────────  │  STATUS_Y-7
│        Power off to cancel           │  STATUS_Y (or status msg)
│  ─────────────────────────────────  │  BTN_HINT_BASE_Y
│   ⬆ (Up)    ⬇ (Down)    ✓ (OK)    │  virtual touch buttons
└──────────────────────────────────────┘  y=480
```

Font: bitmap incorporato di 11×21 px (`font11x21`). I cerchi dei pulsanti virtuali hanno raggio 27 px, ma le zone di tocco si estendono su **tutta la larghezza in tre colonne uguali** (~107 px ciascuna) per facilitare il tocco mirato.

#### Funzione Snapshot (`ENABLE_SNAPSHOT`)

Quando si compila con `ENABLE_SNAPSHOT`, premere il pulsante BOOT (GPIO0) genera una cattura grezza dello schermo sulla scheda SD. `gfx_snapshot_begin(filepath)` apre il file e scrive un'intestazione di 8 byte (larghezza + altezza come uint32 LE), già impostata a nero. Tutte le chiamate successive a `gfx_flush()` scrivono i dati dei pixel (con byte invertiti per tornare al RGB565 nativo) nel file oltre che sul display. `gfx_snapshot_end()` chiude il file. I file si chiamano `snap000.raw`, `snap001.raw`, ecc., e possono essere convertiti in PNG con `tools/images_converter/raw2png.py`.

---

### `st7796.c` — Driver SPI del display ST7796

Un driver master SPI autonomo e minimale per il controller TFT ST7796. **Non** utilizza `esp_lcd` né il logging di ESP3D — volutamente autonomo, così che l'app factory non abbia dipendenze dai componenti del firmware principale.

| Funzione | Descrizione |
|---|---|
| `st7796_init()` | Libera e reinizializza il bus SPI (TFT_HOST), collega il dispositivo, reset hardware tramite il pin RST, invia la sequenza di inizializzazione: sleep-out, MADCTL, formato pixel 0x55, regolazione gamma |
| `st7796_backlight(bool on)` | Porta il GPIO `TFT_LED` alto (acceso) o basso (spento) |
| `st7796_flush(x0,y0,x1,y1,data,len)` | Imposta le finestre di indirizzo colonna (0x2A) + indirizzo riga (0x2B), invia i dati pixel 0x2C in blocchi DMA da 4096 byte |
| `lcd_cmd(uint8_t cmd)` | Porta DC basso, trasmette un comando di 1 byte tramite polling SPI |
| `lcd_data(uint8_t *data, int len)` | Porta DC alto, trasmette N byte tramite polling SPI |
| `lcd_data_byte(uint8_t val)` | Wrapper di comodo per un singolo byte per `lcd_data` |

**Mappatura dell'orientamento MADCTL**: la scheda richiede MADCTL `0x88` (verticale, solo mirror-Y). La sequenza di inizializzazione sceglie da una `rotation_map[]` a 4 voci indicizzata da `SCREEN_ROTATION` in `hw_config.h`. Questo corrisponde alla correzione del BSP principale: `esp_lcd_panel_mirror(handle, false, true)` applicata dopo `st7796_spi_configure()`.

**Pulizia del bus SPI al re-ingresso**: `spi_bus_free(TFT_HOST)` viene chiamato prima di `spi_bus_initialize()` per scartare lo stato lasciato dall'immagine firmware precedente. Questo è sicuro anche se il bus non è mai stato inizializzato.

> **Vedi anche:** [`display_spi_drivers.md`](display_spi_drivers.md) per il driver vendor condiviso `disp_st7796` usato dal firmware principale. La sequenza di inizializzazione del driver di fabbrica è derivata da quella sorgente ma reimplementata senza l'astrazione del pannello `esp_lcd`.

---

### `gfx.c` — Libreria grafica minimale

Una libreria grafica orientata alle righe, senza framebuffer. Ogni disegno invia i dati pixel direttamente a `st7796_flush()` riga per riga, usando un singolo `line_buf[SCREEN_WIDTH]` statico: nessuna allocazione sull'heap.

#### API di disegno

| Funzione | Descrizione |
|---|---|
| `gfx_init()` | Nessuna operazione (progettazione senza framebuffer; lo snapshot è su richiesta) |
| `gfx_clear(color)` | Riempe l'intero schermo 320×480 con un colore, riga per riga |
| `gfx_fill_rect(x,y,w,h,color)` | Rettangolo pieno con clipping ai bordi dello schermo |
| `gfx_rect(x,y,w,h,color)` | Rettangolo del contorno tramite 4 chiamate `hline`/`vline` |
| `gfx_hline(x,y,w,color)` | Linea orizzontale che usa `line_buf` |
| `gfx_vline(x,y,h,color)` | Linea verticale, una chiamata `flush` per pixel |
| `gfx_draw_char(x,y,c,fg,bg)` | Renderizza un carattere 11×21 dal font bitmap incorporato |
| `gfx_draw_string(x,y,str,fg,bg)` | Renderizza una stringa terminata da null, si ferma al bordo dello schermo |
| `gfx_snapshot_begin(path)` | Apre il file SD, scrive l'header di 8 byte, pre-riempie con nero |
| `gfx_snapshot_end()` | Chiude il file dello snapshot |
| `gfx_snapshot_is_capturing()` | Restituisce `true` finché un file snapshot è aperto |

**Codifica dei colori**: i colori vengono passati in RGB565 nativo host-endian. La libreria scambia i byte internamente (`swapped = (c >> 8) | (c << 8)`) prima dell'invio a SPI. La macro `GFX_RGB565(r,g,b)` impacchetta 5/6/5 bit.

**Percorso di scrittura dei pixel dello snapshot** (`snap_write`): riceve i dati pixel con i byte scambiati (come inviati a SPI), li ridiscambia per ogni pixel riportandoli a RGB565 nativo, poi esegue `fseek` alla posizione corretta del file (`8 + row × SCREEN_WIDTH × 2 + col × 2`) e scrive. Questo consente di acquisire mentre si gestisce contemporaneamente il display.

---

### `touch.c` / `touch.h` — Driver touch resistivo XPT2046

A differenza di [`esp32_2432s028r`](esp32_2432s028r.md), che usa un bus SPI bit-banged dedicato per l'XPT2046, l'ESP32-3248S035R instrada l'XPT2046 sullo **stesso bus SPI hardware** dello ST7796, con il proprio pin CS (`TOUCH_SPI_CS_PIN`). Il dispositivo touch viene aggiunto come secondo slave SPI tramite `spi_bus_add_device()` dopo che `st7796_init()` ha inizializzato il bus.

#### Tipi di dati

```c
typedef struct {
    bool    pressed;   // true if touch detected above pressure threshold
    int16_t x;         // calibrated screen X coordinate [0, SCREEN_WIDTH)
    int16_t y;         // calibrated screen Y coordinate [0, SCREEN_HEIGHT)
} touch_point_t;
```

#### Flusso dei dati di lettura touch

```mermaid
sequenceDiagram
    participant Main as ciclo main.c
    participant Touch as touch.c
    participant SPI as SPI Master (TFT_HOST)
    participant XPT as IC XPT2046

    Main->>Touch: touch_read()
    Touch->>SPI: read_reg12(0xB0) Z1
    SPI->>XPT: [0xB0, 0x00, 0x00] (TOUCH_CS attivato)
    XPT-->>SPI: rx[1:2] → z1 = (rx[1]<<8 | rx[2]) >> 3
    Touch->>SPI: read_reg12(0xC0) Z2
    XPT-->>SPI: z2
    Touch->>Touch: z = z1 + 4095 - z2\nz < 300 → non premuto, return
    Touch->>SPI: read_reg12(0xD0) X
    XPT-->>SPI: raw_x (ADC a 12 bit)
    Touch->>SPI: read_reg12(0x90) Y
    XPT-->>SPI: raw_y (ADC a 12 bit)
    Touch->>Touch: applica i flag SWAP_XY / MIRROR\ncalibrate() → coordinate in pixel
    Touch-->>Main: touch_point_t {pressed=true, x, y}
```

**Rilevamento della pressione**: usa la formula `z = Z1 + 4095 − Z2`. Una soglia di 300 distingue i tocchi reali dal rumore.

**Calibrazione** (`calibrate()`): mappatura lineare dall'intervallo ADC grezzo a 12 bit `[TOUCH_CALIBRATION_X_MIN, TOUCH_CALIBRATION_X_MAX]` ai pixel dello schermo `[0, SCREEN_WIDTH]`. Le costanti e i flag di swap/mirror sono definiti in `hw_config.h`.

**`read_reg12(cmd)`**: una transazione full-duplex a 24 bit — byte di comando seguito da due byte dummy — genera il clock per la risposta a 16 bit, poi `>> 3` estrae il valore ADC a 12 bit. Questo corrisponde alla convenzione usata da `touch_xpt2046_def.h::touch_xpt2046_spi_read_reg12` del BSP principale.

> **Resistivo vs capacitivo**: la variante `-r` richiede le costanti di calibrazione e il rilevamento della pressione. La variante capacitiva `-c` ([esp32_3248s035c_factory.md](esp32_3248s035c_factory.md)) riporta direttamente le coordinate in pixel e non richiede calibrazione.

---

### `buttons.c` — driver dei pulsanti GPIO

Supporta fino a tre pulsanti (`BTN_1`, `BTN_2`, `BTN_3`) mappati sui pin GPIO di `hw_config.h`. Sull'ESP32-3248S035R, tutti i pin dei pulsanti sono `GPIO_NUM_NC`.

| Funzione | Descrizione |
|---|---|
| `buttons_init()` | Calcola `pin_mask`; salta completamente la configurazione GPIO se la maschera è 0 |
| `button_is_pressed(btn)` | Restituisce `true` se il livello GPIO è LOW (attivo basso); protegge dai pin non validi |
| `button_wait_press(timeout_ms)` | Effettua il polling a intervalli di 20 ms; debounce 50 ms; attende il rilascio; restituisce l'ID o `BTN_NONE`. `timeout_ms=0` significa infinito. |
| `pin_bit(gpio_num)` | Restituisce `1ULL << pin` se è valido, altrimenti `0ULL` — evita l'UB da shift negativo su `GPIO_NUM_NC` |

Il timeout di 100 ms usato nel loop principale mantiene reattivi il polling dell'encoder e del touch anche quando non viene premuto alcun pulsante.

---

### `encoder.c` — driver dell'encoder rotativo

Usa la periferica **PCNT** (contapulsanti) di ESP-IDF per la decodifica in quadratura. Vengono configurati due canali:
- **Canale A**: fronti su `ENCODER_A_PIN`, livello da `ENCODER_B_PIN`
- **Canale B**: fronti su `ENCODER_B_PIN`, livello da `ENCODER_A_PIN`

Decodifica in quadratura: il canale A aumenta al fronte di salita quando B è basso e diminuisce al fronte di discesa; il canale B inverte questo comportamento. Un filtro anti-glitch di 1000 ns corrisponde alla configurazione PCNT del firmware principale.

`encoder_read()` restituisce gli **scatti di detent** accumulati (`raw_count / PULSES_PER_DETENT`, predefinito 4) dalla chiamata precedente, poi azzera il contatore. Nel loop principale, la rotazione in senso orario è mappata su `menu_move(-1)` (su) e quella antioraria su `menu_move(+1)` (giù).

Sull'ESP32-3248S035R, entrambi i pin dell'encoder sono `GPIO_NUM_NC`: `encoder_init()` restituisce immediatamente `ESP_OK` e `encoder_read()` restituisce sempre 0.

---

### `buzzer.c` — buzzer bit-bang

Genera un breve bip a onda quadra tramite il toggle diretto dei GPIO (senza PWM/LEDC). Parametri: 2700 Hz, durata 40 ms (~108 cicli di semiperiodo). `buzzer_beep_short()` usa `esp_rom_delay_us()` — una **chiamata bloccante (~40 ms)** — usata solo per il feedback della pressione del touch, dove una breve pausa è accettabile.

Sull'ESP32-3248S035R, `BUZZER_PIN` è `GPIO_NUM_NC`: entrambe le funzioni sono protette da `GPIO_IS_VALID_GPIO()` e diventano non-op silenziose.

---

### `sdcard.c` — driver della scheda SD SPI

Monta un filesystem FAT sulla scheda SD tramite `sdspi_host`. Il bus SPI viene inizializzato una sola volta (flag `spi_bus_inited`) e riutilizzato nei cicli di mount/unmount. L'host SPI della SD (`SD_SPI_HOST`) è distinto dall'host del display (`TFT_HOST`).

| Funzione | Descrizione |
|---|---|
| `sdcard_mount()` | Inizializza il bus SPI (una volta), configura il CS del dispositivo + la frequenza, chiama `esp_vfs_fat_sdspi_mount()` su `/sdcard` |
| `sdcard_unmount()` | Chiama `esp_vfs_fat_sdcard_unmount()`, imposta `card = NULL`; il bus SPI resta inizializzato per non interferire con lo SPI del TFT |

Dopo un mount riuscito, l'I/O standard POSIX sui file funziona su `/sdcard/`. È così che vengono accessi tutti i file del firmware e delle risorse.

---

### `factory_log.h` — gate del log di debug

Un gate del log a tempo di compilazione, controllato in modo indipendente dai livelli di log di `sdkconfig` tramite l'opzione CMake `ENABLE_FACTORY_DEBUG_LOG`.

```c
// Enabled only when ENABLE_FACTORY_DEBUG_LOG=ON
#if FACTORY_LOG_LEVEL
    #define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
    #define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`factory_log_silence_sd_stack()` disattiva 8 tag di log SD/FAT/SDMMC a runtime tramite `esp_log_level_set(..., ESP_LOG_NONE)`. Questo è necessario nelle build di debug (`FACTORY_LOG_LEVEL=1` alza il limite superiore dei log in sdkconfig) per impedire che la verbosità interna dello stack SD oscuri i log della stessa app factory. Viene chiamata come primissima operazione in `app_main()`.

---

## Meccanismo di backup / ripristino dei dati OTA

L'invariante più critica del sistema di ripristino. L'interazione tra il firmware principale e l'app factory deve essere perfettamente simmetrica.

```mermaid
sequenceDiagram
    participant Main as Firmware principale\n(esp444.cpp)
    participant Flash as SPI Flash
    participant Factory as App di fabbrica\n(restore_otadata_from_backup)

    Note over Main: L'utente invia [ESP444]FACTORY
    Main->>Flash: Legge le voci otadata correnti (0x10000, 64B)
    Main->>Flash: Scrive entry1 nel settore di backup (0xB000, 32B)
    Main->>Flash: Scrive entry2 nel settore di backup (0xB000+32, 32B)
    Main->>Flash: Scrive il magic 0xAA55AA55 in (0xB000+0x40)
    Main->>Flash: esp_ota_set_boot_partition("factory")
    Main->>Main: esp_restart()

    Note over Factory: app_main() - prima operazione
    Factory->>Flash: Legge il magic in (0xB000+0x40)
    Flash-->>Factory: 0xAA55AA55 → backup presente
    Factory->>Flash: Legge entry1 (0xB000, 32B)
    Factory->>Flash: Lettura entry2 (0xB000+32, 32B)
    Factory->>Flash: Cancellazione settore otadata 0 (0x10000, 4KB)
    Factory->>Flash: Cancellazione settore otadata 1 (0x11000, 4KB)
    Factory->>Flash: Scrittura entry1 → 0x10000
    Factory->>Flash: Scrittura entry2 → 0x11000
    Factory->>Flash: Cancellazione settore di backup (0xB000, 4KB)
    Note over Factory: otadata completamente ripristinato - sicuro in caso di spegnimento
```

**Elenco dei vincoli per `OTADATA_BACKUP_OFFSET` (`0xB000`)**:
- Dopo la fine del bootloader ✓
- Prima della tabella delle partizioni (`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`) ✓
- Nessuna sovrapposizione di partizioni (prima partizione = NVS a 0xD000) ✓
- Allineato a 4 KB ✓

**`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** deve essere impostato nello `sdkconfig` della factory. `esp_flash_erase_region(NULL, 0xB000, ...)` prende di mira un indirizzo inferiore alla prima partizione — ESP-IDF lo interrompe per impostazione predefinita.

> **Nota sul porting:** quando si adatta questa app factory a una nuova scheda, `OTADATA_BACKUP_OFFSET` deve essere ricalcolato in base al layout della flash di quella scheda e lo **stesso valore** deve comparire sia in questo file sia in `esp444.cpp` del firmware principale.

---

## Differenze rispetto alla variante capacitiva (`esp32_3248s035c`)

| Aspetto | `esp32_3248s035r` (questo modulo) | `esp32_3248s035c` |
|---|---|---|
| Controller touch | XPT2046 (resistivo, SPI) | Capacitivo (I²C o SPI dedicato) |
| Bus SPI del touch | **Condiviso** con il display (TFT_HOST, secondo pin CS) | Interfaccia separata |
| Calibrazione del touch | riscalatura lineare di `calibrate()` dalle costanti ADC in `hw_config.h` | Non richiesta |
| Rilevamento della pressione | `z = Z1 + 4095 − Z2`, soglia 300 | Non applicabile |
| `touch_init()` | `spi_bus_add_device()` su TFT_HOST | Inizializzazione diversa |
| Driver del display (`st7796.c`) | MADCTL `0x88`, mirror-Y tramite `rotation_map[]` | Stessa logica di orientamento |
| Bootloader personalizzato | Nessuno | Nessuno |
| `main.c`, `gfx.c`, `buttons.c`, `encoder.c`, `buzzer.c`, `sdcard.c` | Identici a `esp32_3248s035c` | Identici a `esp32_3248s035r` |

> **Vedi anche:** [`esp32_3248s035c_factory.md`](esp32_3248s035c_factory.md)

## Integrazione con il sistema di build

> **Vedi anche:** [`esp32_3248s035r_build_scripts.md`](esp32_3248s035r_build_scripts.md) per il sistema di build completo della variante.

L'app factory viene compilata da `boards/esp32_3248s035r/Factory/` come progetto ESP-IDF separato tramite `build_scripts/build_one.py`. Opzioni CMake principali:

| Opzione CMake | Predefinito | Effetto |
|---|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | OFF | ON: imposta `FACTORY_LOG_LEVEL=1`, abilita `FACTORY_LOGD` e alza il livello massimo di log in sdkconfig |
| `ENABLE_SNAPSHOT` | OFF | ON: abilita il trigger snapshot su GPIO0 e tutte le funzioni `gfx_snapshot_*`; richiede una scheda SD |
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | Deve restare OFF — questa scheda non ha un pulsante fisico da tenere premuto all'avvio |

`build_variant()` in `common.py` esegue CMake, genera le risorse UI, copia gli artefatti factory nella directory dell'installer, crea il pacchetto `ui_resources_kit` e registra le dimensioni dei binari.

---

## Relazione con gli altri moduli

```mermaid
graph TD
    FACTORY["esp32_3248s035r_factory\n(this module)"]

    BSP["esp32_3248s035r_bsp\nMain firmware BSP:\nboard_init, LVGL, control events"]
    BUILD["esp32_3248s035r_build_scripts\nVariant builder"]
    SIBLING_C["esp32_3248s035c_factory\nCapacitive touch variant\n(same menu/gfx logic)"]
    PIBOT["pibot_pendant_v1_0_factory_app\nReference implementation\n(physical buttons/encoder/buzzer)"]
    DISP_DRV["display_spi_drivers\nShared disp_st7796 vendor driver\n(main firmware only)"]
    TOUCH_DRV["touch_drivers\ntouch_xpt2046 vendor driver\n(main firmware only)"]
    DOCS_FACTORY["docs/Factory/\nFactory app and bootloader docs"]

    FACTORY -->|"rispecchia la configurazione pin/calibrazione"| BSP
    FACTORY -->|"generato da"| BUILD
    FACTORY -->|"identical menu/gfx,\ndifferent touch driver"| SIBLING_C
    FACTORY -->|"derived from\n(adds touch-only nav)"| PIBOT
    FACTORY -.->|"reimplementazione autonoma di"| DISP_DRV
    FACTORY -.->|"reimplementazione autonoma di"| TOUCH_DRV
    FACTORY -->|"riferimento"| DOCS_FACTORY
```

- **[`esp32_3248s035r_bsp.md`](esp32_3248s035r_bsp.md)**: BSP del firmware principale per lo stesso hardware — include LVGL, `board_init()`, `touch_calibrate()` e `control_events_init()`. L'app di fabbrica evita deliberatamente questa dipendenza.
- **[`esp32_3248s035c_factory.md`](esp32_3248s035c_factory.md)**: L'app di fabbrica della scheda sorella a touch capacitivo. Differiscono solo `touch.c` (e alcuni dettagli minori sull'orientamento).
- **[`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md)**: L'implementazione di riferimento che ha stabilito il pattern di recupero condiviso. Pulsanti fisici, encoder e buzzer sono presenti su quella scheda; la versione 3248S035R conserva quei percorsi di codice come operazioni nulle silenziose tramite le protezioni `GPIO_IS_VALID_GPIO()`.
- **[`display_spi_drivers.md`](display_spi_drivers.md)**: Il driver vendor ESP-LCD condiviso `disp_st7796` usato dal firmware principale. Il `st7796.c` di fabbrica reimplementa la stessa sequenza di inizializzazione senza quel framework.
- **[`touch_drivers.md`](touch_drivers.md)**: Il driver vendor `touch_xpt2046` usato dal BSP principale. Il `touch.c` di fabbrica è una reimplementazione più semplice che usa `spi_master` diretto.
