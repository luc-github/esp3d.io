---
title: "pibot_pendant_v1_0_factory_app_main"
---

# pibot_pendant_v1_0_factory_app_main

## Panoramica

Il modulo `pibot_pendant_v1_0_factory_app_main` è il **livello di logica principale dell'applicazione di ripristino factory del PiBot Pendant v1.0**. Viene eseguito come immagine firmware ESP-IDF indipendente, flashata nella partizione OTA `factory`, e fornisce un ambiente di ripristino autonomo e indipendente che opera completamente al di fuori del firmware principale del pulsantiera.

Quando l'utente tiene premuto **BTN3** all'accensione, il bootloader personalizzato rileva la pressione, esegue il backup della tabella delle partizioni OTA (`otadata`) in un settore flash riservato, cancella l'`otadata` attiva (così il bootloader ROM ESP-IDF seleziona la partizione factory) ed esegue un reset software. L'app factory si avvia quindi, ripristina `otadata` dal backup, visualizza un menu navigabile sul display ILI9341 e consente all'operatore di avviare uno slot OTA specifico o di flashare nuovo firmware / risorse UI direttamente da una scheda microSD.

Questo modulo è il punto di ingresso e l'orchestratore di quell'ambiente di ripristino. Gestisce il flusso di controllo di primo livello, la macchina a stati del menu, tutte le chiamate di rendering e tutte le sequenze di scrittura sulla flash.

> **Moduli correlati:**
> - Astrazione hardware del display → [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)
> - Periferiche di input (pulsanti, encoder, touch, buzzer) → [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md)
> - Archiviazione su scheda SD → [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md)
> - Hook del bootloader che attivano il ripristino → [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)
> - Pacchetto di supporto alla scheda (firmware principale) → [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md)

---

## Architettura

### Confini del modulo

L'app di ripristino factory è un'immagine firmware **completamente separata** dal firmware principale del pulsantiera. Risiede nell'albero `boards/pibot_pendant_v1_0/Factory/` e viene compilato in modo indipendente. A runtime non esistono percorsi di codice condivisi con il firmware principale.

```mermaid
graph TD
    subgraph "Layout della flash"
        BL["Bootloader\n0x0000"]
        PT["Partition Table\n0xC000"]
        NVS["NVS\n0xD000"]
        FACTORY["factory partition\n(Factory App)"]
        APP0["app0 / ota_0\n(Main Firmware)"]
        APP1["app1 / ota_1\n(Main Firmware - 8MB only)"]
        OTADATA["otadata\n0x10000"]
        BACKUP["Backup Sector\n0xB000 (pre-partition)"]
        UIRES["ui_resources\n(Custom Data Partition)"]
    end

    BL --> PT --> NVS
    PT --> FACTORY
    PT --> APP0
    PT --> APP1
    PT --> OTADATA
    PT --> UIRES
    BL -.-> BACKUP

    style FACTORY fill:#2a4a7a,color:#fff
    style BACKUP fill:#5a3030,color:#fff
    style OTADATA fill:#3a5a3a,color:#fff
```

### Struttura interna del modulo

```mermaid
graph TD
    MAIN["main.c\n(pibot_pendant_v1_0_factory_app_main)\n- app_main, menu FSM, OTA actions"]

    subgraph Livello display - pibot_pendant_v1_0_factory_app_display
        GFX["gfx.c\n- framebuffer, drawing primitives,\nsnapshot capture"]
        ILI["ili9341.c\n- SPI panel driver,\nILI9341 init sequence, flush"]
    end

    subgraph Livello input - pibot_pendant_v1_0_factory_app_input
        BTN["buttons.c\n- GPIO polling, debounce"]
        ENC["encoder.c\n- PCNT quadrature decode"]
        TCH["touch.c\n- FT6336U I2C polling"]
        BUZ["buzzer.c\n- GPIO tone generation"]
    end

    subgraph Livello di archiviazione - pibot_pendant_v1_0_factory_app_storage
        SDC["sdcard.c\n- SPI+FAT VFS mount/unmount"]
    end

    MAIN --> GFX
    GFX --> ILI
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC

    style MAIN fill:#2a4a7a,color:#fff
```

---

## Handshake di boot e recupero

Il ciclo di vita del recupero di fabbrica comprende tre fasi distinte nel bootloader e nell'app di fabbrica. Comprendere questo handshake è essenziale prima di modificare uno dei due lati.

```mermaid
sequenceDiagram
    participant User
    participant Bootloader as Bootloader personalizzato<br/>(hooks.c)
    participant ROM as Bootloader ROM
    participant Factory as App factory<br/>(main.c)
    participant Flash as SPI Flash

    User->>Bootloader: Tenere premuto BTN3 all'accensione
    Bootloader->>Bootloader: Rilevare la pressione di BTN3 (debounce con 5 campioni)
    Bootloader->>Bootloader: beep_short() - conferma
    Bootloader->>Flash: backup_and_erase_otadata()<br/>• Leggere i settori otadata → 0xB000<br/>• Scrivere il magic 0xAA55AA55 in 0xB040<br/>• Cancellare l'otadata attivo (0x10000)
    Bootloader->>Bootloader: beep_confirm() - successo
    Bootloader->>ROM: esp_rom_software_reset_system()
    ROM->>Factory: Avvio della partizione factory<br/>(otadata vuoto → factory selezionata)
    Factory->>Flash: restore_otadata_from_backup()<br/>• Controllare il magic in 0xB040<br/>• Leggere le voci da 0xB000<br/>• Scrivere di nuovo in 0x10000<br/>• Cancellare il settore di backup
    Factory->>User: Mostrare il menu di recupero
    Note over Factory,User: Lo spegnimento in qualsiasi momento ora<br/>ripristina lo slot OTA corretto
```

> **Garanzia di sicurezza:** `restore_otadata_from_backup()` viene eseguita come primissima azione in `app_main()`, prima che qualsiasi hardware venga inizializzato. Ciò garantisce che anche uno spegnimento immediato dopo l'ingresso nel recupero restituisca il dispositivo allo slot OTA precedentemente attivo.

---

## Riferimento dei componenti

### `app_main` — Punto di ingresso e loop principale

**File:** `boards/pibot_pendant_v1_0/Factory/main/main.c`

`app_main()` è il punto di ingresso di primo livello chiamato dal task di avvio di ESP-IDF. Esegue una sequenza di inizializzazione rigorosamente ordinata, costruisce il menu, quindi gestisce un loop di eventi.

#### Ordine di inizializzazione

```mermaid
flowchart TD
    A["factory_log_silence_sd_stack()"] --> B["restore_otadata_from_backup()"]
    B --> C["ili9341_init() + ili9341_backlight(true)"]
    C --> D["gfx_init()"]
    D --> E["buttons_init()"]
    E --> F["encoder_init()"]
    F --> G["touch_init()"]
    G --> H["buzzer_init()"]
    H --> I["Rilevamento partizioni\n(app0 sempre, app1 se presente)"]
    I --> J["Rilevamento dei file della scheda SD\nprobe_sd_files()"]
    J --> K["Costruzione di menu_items[]"]
    K --> L["draw_menu()"]
    L --> M["Ciclo eventi principale"]

    style A fill:#3a3a5a,color:#fff
    style B fill:#5a3a3a,color:#fff
    style M fill:#2a4a2a,color:#fff
```

Se `ili9341_init()` fallisce, `app_main()` chiama `abort()` dopo un ritardo di 200 ms per lo svuotamento della UART: il display è una dipendenza assoluta; non esiste alcun percorso di rendering alternativo.

#### Ciclo principale degli eventi

Il ciclo interroga tutte le sorgenti di input senza blocchi RTOS tra una sorgente e l'altra (breve timeout di 100 ms su `button_wait_press`):

```mermaid
flowchart LR
    LOOP(["Loop infinito"]) --> SNAP["snapshot_check()\nSolo ENABLE_SNAPSHOT"]
    SNAP --> ENC["encoder_read()\nenc>0 → menu_move(-1)\nenc<0 → menu_move(+1)"]
    ENC --> BTN["button_wait_press(100ms)\n→ dispatch_button()"]
    BTN --> TCH["touch_read()\nHit-test → dispatch_button()"]
    TCH --> LOOP
```

Gli eventi touch prevedono una sequenza di **feedback visivo e acustico** prima di chiamare `dispatch_button()`:
1. `draw_button_hint_pressed(vbtn)` — ridisegna il cerchio in viola
2. `buzzer_beep_short()` — tono breve
3. ritardo di 80 ms
4. `draw_button_hints()` — ripristina i colori normali
5. `dispatch_button(vbtn)` — esegue l'azione

---

### Gestione dei dati OTA

#### `restore_otadata_from_backup`

Legge il backup del bootloader scritto in `0xB000`, valida la parola magica `0xAA55AA55` all'offset `0x40`, riscrive le due voci `otadata` in `0x10000` / `0x11000`, quindi cancella il settore di backup in modo che il ripristino non si ripeta a nessun avvio successivo da questa partizione factory.

```c
// Flash layout used by this function — must match bootloader hooks.c EXACTLY
#define OTADATA_OFFSET          0x10000   // Live otadata sector 1
#define OTADATA_SECTOR_SIZE     0x1000    // 4 KB per sector
#define OTADATA_ENTRY_SIZE      32        // Bytes per otadata entry
#define OTADATA_BACKUP_OFFSET   0xB000    // Reserved backup sector (pre-partition)
#define BACKUP_MAGIC_OFFSET     0x40      // Magic word offset within backup sector
#define BACKUP_MAGIC            0xAA55AA55
```

> ⚠️ **Nota sul porting:** `OTADATA_BACKUP_OFFSET` deve soddisfare contemporaneamente tre vincoli:
> 1. Dopo la fine del bootloader (~0x5980 per questa scheda)
> 2. Prima della tabella delle partizioni (`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`)
> 3. Allineato a 4 KB
>
> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` deve essere impostato nel `sdkconfig` di fabbrica perché `esp_flash_erase_region()` prende di mira un indirizzo inferiore alla prima partizione.

#### `boot_partition`

Cerca l'etichetta della partizione richiesta con `esp_partition_find_first()`, la imposta come partizione di boot tramite `esp_ota_set_boot_partition()` e chiama `esp_restart()`. In caso di errore, ridisegna il menu con uno stato di errore.

---

### Sistema del menu

#### Modello dati

```c
typedef struct {
    const char   *label;      // Display text
    menu_action_t action;     // BOOT_APP0 | BOOT_APP1 | SD_UPDATE_APP0 | SD_UPDATE_APP1 | SD_UPDATE_RES
    uint16_t      color;      // RGB565 text colour when not selected
} menu_item_t;

static menu_item_t menu_items[MENU_MAX_ITEMS];  // Up to 8 entries
static int menu_count    = 0;                   // Populated entries
static int menu_selected = 0;                   // Highlighted index
```

Le voci del menu sono sempre costruite dallo stesso insieme; le voci `app1` appaiono solo quando la partizione viene rilevata:

| Etichetta elemento | Enum azione | Mostrato quando |
|---|---|---|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | Sempre |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | `has_app1 == true` |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | Sempre |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | `has_app1 == true` |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | Sempre |

#### Funzioni di navigazione del menu

| Funzione | Descrizione |
|---|---|
| `menu_move(direction)` | Sposta la selezione di `±1`, con ritorno all'inizio ai limiti |
| `menu_select(index)` | Imposta `menu_selected`, azzera lo stato, ridisegna solo gli elementi precedente e nuovo |
| `dispatch_button(btn)` | BTN1 → `menu_move(-1)`, BTN2 → `menu_move(+1)`, BTN3 → `execute_selected_action()` |
| `execute_selected_action()` | Esegue lo switch su `menu_items[menu_selected].action` e chiama l'azione appropriata |

---

### Sistema di rendering

Il sistema di rendering utilizza un approccio di **push diretto delle scanline**: le primitive calcolano i dati dei pixel in piccoli buffer sullo stack e scrivono immediatamente sull'ILI9341 tramite SPI. Non esiste un grafo della scena LVGL mantenuto in memoria né un framebuffer a schermo intero in RAM.

#### Layout dello schermo

```
┌──────────────────────────────────────┐  y=0
│  PiBot Recovery vX.X.X              │  y=10  (title, centered)
│  ─────────────────────────────────  │  y=30  (separator line)
│  Active: app0                        │  y=40  (active OTA slot)
│  SD: FW RES                          │  y=61  (SD file indicators)
│  ─────────────────────────────────  │  y=78  (separator line)
│  [ Boot app0             ]           │  y=83  (menu item 0, MENU_START_Y)
│  > SD -> app0            <           │  y=113 (selected item, highlighted)
│  [ SD -> resources       ]           │  y=143 (menu item 2)
│  ─────────────────────────────────  │  STATUS_Y-5
│  Power off to cancel                 │  STATUS_Y  (footer / status message)
│══════════════════════════════════════│  BTN_HINT_BASE_Y (separator line)
│   ↑          ↓          ✓           │  BTN_HINT_CY  (button circles)
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

#### Funzioni di disegno

| Funzione | Cosa disegna |
|---|---|
| `draw_header()` | Pulisce lo schermo a nero, bordo bianco, stringa del titolo, primo separatore |
| `draw_menu()` | Ridisegno a schermo intero: header + informazioni OTA + indicatori SD + tutte le voci + footer + barra dei suggerimenti |
| `draw_menu_item(index)` | Singola voce: pulisce l'area, riquadro di evidenziazione se selezionata, etichetta con il colore corretto |
| `draw_sd_indicators()` | Etichetta `SD:` + `FW` (verde) e/o `RES` (ciano) se vengono rilevati file su SD |
| `draw_footer_zone()` | Messaggio di stato o testo predefinito "Power off to cancel", centrato |
| `draw_flashing_screen()` | Header + titolo "Flashing…" + avviso "Do NOT power off!" |
| `draw_progress(percent)` | Contorno della barra di avanzamento centrata + riempimento proporzionale + testo della percentuale |
| `draw_result(success, msg)` | Successo (`msg` verde) o fallimento ("FAILED! Power cycle." rosso) nell'area inferiore |
| `draw_button_hints()` | Linea di separazione + tre pulsanti con icona circolare nella barra dei suggerimenti |
| `draw_button_hint_at(cx, cy, btn, color)` | Un cerchio a doppio tratto + icona centrata alla posizione in pixel indicata |
| `draw_button_hint_pressed(btn)` | Ricolora un pulsante con `BTN_PRESSED_COLOR` (viola) come feedback della pressione |

#### Disegno di icone primitive

Le icone vengono disegnate con chiamate dirette a `gfx_hline()` (senza ricerca di font o bitmap). Tutte le funzioni delle icone prendono `(cx, cy)` come centro dell'icona, progettate per adattarsi all'interno di un cerchio di raggio 20:

```mermaid
graph LR
    CIRCLE["draw_circle(cx,cy,r,color)\nAlgoritmo del punto medio\nContorno a doppio tratto"]
    UP["draw_up_arrow(cx,cy,color)\nPunta di freccia di 7 righe + fusto di 10 righe"]
    DOWN["draw_down_arrow(cx,cy,color)\nFusto di 10 righe + punta di freccia di 7 righe"]
    CHECK["draw_check_mark(cx,cy,color)\nScala ×2, spessore 3px, riga di giunzione"]
    HINT["draw_button_hint_at()\nComposizione di cerchio + icona"]

    CIRCLE --> HINT
    UP --> HINT
    DOWN --> HINT
    CHECK --> HINT
```

#### Gestione dello stato / del footer

```c
static char     last_status_msg[40] = "";
static uint16_t last_status_color   = 0;
```

- `show_status(msg, color)` — memorizza il messaggio e ridisegna solo la zona del footer
- `clear_status()` — cancella il messaggio e ripristina il valore predefinito "Power off to cancel"
- `draw_footer_zone()` — ridisegno idempotente guidato da `last_status_msg`

---

### Rilevamento dei file SD

`probe_sd_files()` monta la scheda SD, controlla la presenza di `esp3dfw.bin` e `ui_resources.bin`, poi la smonta. I risultati (`sd_has_fw`, `sd_has_res`) sono booleani a livello di modulo usati da `draw_sd_indicators()`.

```
/sdcard/
├── esp3dfw.bin          ← detected → sd_has_fw = true
├── esp3dfw.ok           ← renamed from esp3dfw.bin on successful flash
├── esp3dfw.bad          ← renamed from esp3dfw.bin on failed flash
├── ui_resources.bin     ← detected → sd_has_res = true
├── ui_resources.ok      ← renamed on successful flash
└── ui_resources.bad     ← renamed on failed flash
```

Le voci del menu di aggiornamento da SD sono **sempre mostrate** indipendentemente dal rilevamento dei file. Il rilevamento controlla solo la riga indicatore a `y=61`. L'operatore può inserire una scheda SD dopo essere entrato nella modalità di recovery e usare le voci immediatamente.

---

### Azione di flash del firmware — `action_sd_update`

Flascha `esp3dfw.bin` dalla SD alla partizione OTA di destinazione usando l'API OTA di ESP-IDF (`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`).

```mermaid
flowchart TD
    A["Find target partition\nesp_partition_find_first()"] --> B["Mount SD card\nsdcard_mount()"]
    B --> C["fopen('/sdcard/esp3dfw.bin')"]
    C --> D["Validate size\n0 < size <= partition size"]
    D --> E["draw_flashing_screen()"]
    E --> F["esp_ota_begin(update_part, fw_size)"]
    F --> G{{"Read 1KB chunk\nfread(buf, 1024)"}}
    G --> H["esp_ota_write(ota_handle, buf, len)"]
    H --> I["draw_progress(percent)"]
    I -->|altri dati| G
    I -->|tutto scritto| J["esp_ota_end(ota_handle)"]
    J --> K["esp_ota_set_boot_partition(update_part)"]
    K --> L["draw_result(true, 'Success! Rebooting...')"]
    L --> M["rename → esp3dfw.ok\nsdcard_unmount()\n2s delay\nesp_restart()"]

    B -->|errore| ERR["show_status error\nreturn"]
    C -->|errore| ERR
    D -->|errore| ERR
    F -->|errore| ERR2["show_status errore\nreturn"]
    H -->|fail| FAIL_FLAG["ok = false\nbreak"]
    J -->|fail| FAIL_FLAG
    K -->|fail| FAIL_FLAG
    FAIL_FLAG --> FAIL["esp_ota_abort()\ndraw_result(false)\nrinomina → esp3dfw.bad\nattesa di 3s\ndraw_menu()"]
```

Il blocco di lettura/scrittura da 1 KB è un buffer sullo stack: non è necessaria alcuna allocazione nell'heap nel percorso critico.

---

### Azione di flash delle risorse — `action_sd_update_res`

Flascha `ui_resources.bin` dalla SD alla partizione di dati personalizzata `ui_resources` usando direttamente l'API delle partizioni (`esp_partition_erase_range` + `esp_partition_write`). L'API OTA non viene usata perché non si tratta di una partizione dell'app.

Differenze principali rispetto a `action_sd_update`:
- Legge un header di build di 16 byte (`ESP3` magic + stringa di variante di 12 caratteri) all'offset 0 del file e lo registra nei log prima del flash, consentendo di rilevare subito le discrepanze di variante.
- Usa `esp_partition_erase_range()` (cancellazione completa della partizione) prima della scrittura.
- La partizione di destinazione viene cercata per nome `"ui_resources"` e per tipo `ESP_PARTITION_TYPE_DATA`.

```mermaid
flowchart TD
    A["Trova la partizione dati 'ui_resources'"] --> B["Mount SD\nfopen('/sdcard/ui_resources.bin')"]
    B --> C["Read 16-byte header\nLog variant string if 'ESP3' magic present"]
    C --> D["Validate size\n0 < size <= partition size"]
    D --> E["draw_flashing_screen()"]
    E --> F["esp_partition_erase_range(res_part, 0, res_part->size)"]
    F --> G{{"Legge un blocco di 1KB"}}
    G --> H["esp_partition_write(res_part, offset, buf, len)"]
    H --> I["draw_progress(percent)"]
    I -->|altri dati| G
    I -->|tutto scritto| J["draw_result(ok, 'Done! Rebooting...')"]
    J -->|riuscito| K["rename → ui_resources.ok\nesp_restart()"]
    J -->|non riuscito| L["rename → ui_resources.bad\n3s delay\ndraw_menu()"]
```

---

### Hit-testing del touch

La barra dei pulsanti virtuali occupa gli ultimi `BTN_HINT_H` pixel in basso dello schermo. La zona di hit-test è volutamente più grande dei cerchi disegnati: l'intera larghezza dello schermo è divisa in tre colonne uguali, così qualsiasi tocco nel terzo inferiore viene registrato correttamente.

```
Screen width (240 px)
┌──────────┬──────────┬──────────┐
│  x < 80  │ 80–159   │ x ≥ 160  │
│  BTN_1   │  BTN_2   │  BTN_3   │
│   (↑)    │   (↓)    │   (✓)    │
└──────────┴──────────┴──────────┘
  y ≥ BTN_HINT_BASE_Y only
```

`touch_hint_hit_test(x, y)` restituisce `BTN_NONE` quando `y < BTN_HINT_BASE_Y` (i tocchi sopra la barra dei suggerimenti vengono ignorati da questa funzione e passano al menu, in vista del futuro supporto alla selezione tramite touch).

---

### Sistema di snapshot — `ENABLE_SNAPSHOT` (facoltativo)

Se compilato con `ENABLE_SNAPSHOT`, premendo il **pulsante BOOT (GPIO0)** viene acquisito uno screenshot grezzo sulla scheda SD in qualsiasi momento dell'esecuzione.

```mermaid
flowchart TD
    POLL["snapshot_check()\ncalled from main loop and inside flash actions"] --> CHK{"GPIO0 == 0?"}
    CHK -->|No| DONE["return (non bloccante)"]
    CHK -->|Sì| DEB["50ms debounce\nre-check GPIO0"]
    DEB -->|rilasciato| DONE
    DEB -->|ancora 0| MOUNT["sdcard_mount()\nFind next snap###.raw\n(scan existing files on first call)"]
    MOUNT --> BEGIN["gfx_snapshot_begin('/sdcard/snap000.raw')\n• Write 8-byte header: width + height\n• Pre-fill file body with zeros"]
    BEGIN --> REDRAW["Full screen redraw\ns_snap_in_flash==false → draw_menu()\ns_snap_in_flash==true  → draw_flashing_screen()\n                         + draw_progress(s_flash_last_percent)"]
    REDRAW --> END["gfx_snapshot_end()\nfclose, s_snap_file = NULL"]
    END --> WAIT["Attendere il rilascio di GPIO0 + debounce 50ms"]
    WAIT --> DONE
```

La pipeline degli snapshot è trasparente: `gfx_flush()` replica ogni scrittura di pixel SPI nel file snapshot aperto tramite `snap_write()`, che si posiziona sull'offset di file corretto per ogni regione rettangolare (`x0,y0` → `x1,y1`) e scrive pixel RGB565 con endianness nativo.

**Formato del file grezzo:**
- Byte 0–3: larghezza dello schermo (`uint32_t` little-endian)
- Byte 4–7: altezza dello schermo (`uint32_t` little-endian)
- Byte 8+: pixel RGB565 in ordine row-major (endianness nativo), `width × height × 2` byte in totale

Usa `boards/pibot_pendant_v1_0/Factory/tools/raw2png/snap2png.py` per convertire i file `.raw` in PNG da ispezionare.

---

### Registrazione dei log — `factory_log.h`

La macro `FACTORY_LOGD` è un gate in fase di compilazione controllato dall'opzione CMake `ENABLE_FACTORY_DEBUG_LOG`:

```c
#if FACTORY_LOG_LEVEL        // 1 when ENABLE_FACTORY_DEBUG_LOG=ON, 0 otherwise
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)  // Zero overhead in production
#endif
```

`factory_log_silence_sd_stack()` viene chiamata come **prima istruzione** in `app_main()`. Silenzia a runtime otto tag di driver interni di ESP-IDF (`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`) per impedire che la verbosità dello stack SD inquini l'output seriale, in particolare nelle build di debug in cui il limite superiore dei log in sdkconfig viene innalzato a INFO.

`ESP_LOGW` e `ESP_LOGE` **non vengono mai sottoposte a filtro**: vengono sempre emesse, indipendentemente da `FACTORY_LOG_LEVEL`.

---

## Riepilogo del flusso di dati

```mermaid
flowchart LR
    subgraph Inputs
        BTN_HW["Pulsanti fisici\nBTN1 / BTN2 / BTN3\nGPIO, attivi a livello basso"]
        ENC_HW["Encoder rotativo\nQuadratura PCNT"]
        TCH_HW["Touch capacitivo\nFT6336U su I2C"]
        SD_HW["Scheda SD\nSPI + FAT VFS"]
        SNAP_BTN["GPIO0 (BOOT)\nInnesco snapshot"]
    end

    subgraph "Factory App Main (questo modulo)"
        RESTORE["restore_otadata_from_backup()\nPrima azione in app_main"]
        DISPATCH["dispatch_button()\nGestore unificato degli input"]
        MENU_FSM["FSM del menu\nmenu_move / menu_select\nexecute_selected_action"]
        OTA_FLASH["Azioni di flash OTA\naction_sd_update()\naction_sd_update_res()"]
        RENDER["Rendering\ndraw_menu / draw_flashing_screen\ndraw_progress / draw_result"]
    end

    subgraph Outputs
        DISPLAY["Display ILI9341\n240×320 RGB565 su SPI"]
        FLASH_OUT["SPI Flash\nOTA partitions\nui_resources partition\notadata sector"]
        BUZZER_OUT["Buzzer\nFeedback tone on touch"]
        SNAP_FILE["SD: snap###.raw\nScreenshot files"]
    end

    BTN_HW --> DISPATCH
    TCH_HW --> DISPATCH
    ENC_HW --> MENU_FSM
    DISPATCH --> MENU_FSM
    MENU_FSM --> OTA_FLASH
    MENU_FSM --> RENDER
    OTA_FLASH --> RENDER
    SD_HW --> OTA_FLASH
    RESTORE --> FLASH_OUT
    OTA_FLASH --> FLASH_OUT
    RENDER --> DISPLAY
    SNAP_BTN --> SNAP_FILE
    DISPATCH --> BUZZER_OUT
```

---

## Riferimento delle costanti principali

| Constante | Valore | Scopo |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Indirizzo flash dei dati OTA attivi (settore 1) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Indirizzo del settore di backup del bootloader |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valore sentinella che valida la presenza del backup |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | File di origine per l'aggiornamento del firmware |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | File di origine per l'aggiornamento delle risorse |
| `MENU_START_Y` | `83` | Coordinata Y del primo elemento del menu |
| `MENU_ITEM_H` | `30` | Altezza di ogni elemento del menu in pixel |
| `STATUS_Y` | `SCREEN_HEIGHT − 25 − BTN_HINT_H` | Posizione Y del messaggio di stato nel piè di pagina |
| `BTN_CIRCLE_R` | `20` | Raggio dei cerchi dei suggerimenti dei pulsanti |
| `BTN_HINT_H` | `49` | Altezza totale della barra dei suggerimenti dei pulsanti in pixel |
| `MENU_MAX_ITEMS` | `8` | Numero massimo di voci del menu |
| `BTN_HINT_CX1/CX2/CX3` | `45 / 120 / 195` | Centri X dei cerchi per BTN1 / BTN2 / BTN3 |

---

## Build e flash

L'app factory viene compilata separatamente dal firmware principale. Gli strumenti per il flash si trovano in [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md).

```bash
# Build the factory app
idf.py -C boards/pibot_pendant_v1_0/Factory build

# Flash only factory partition + custom bootloader + partition table
python boards/pibot_pendant_v1_0/Factory/tools/flash_factory.py

# Flash everything (factory + main firmware + resources)
python boards/pibot_pendant_v1_0/Factory/tools/flash_all.py
```

**Flag di funzionalità CMake** (impostati in `Factory/CMakeLists.txt`):

| Flag | Effetto |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | Abilita l'output `FACTORY_LOGD` → `ESP_LOGI` (`FACTORY_LOG_LEVEL=1`) |
| `ENABLE_SNAPSHOT` | Compila la cattura dello screenshot da GPIO0 tramite `snapshot_check()` |

---

## Decisioni di design e vincoli

| Decisione | Motivazione |
|---|---|
| `restore_otadata_from_backup()` viene eseguito prima di qualsiasi inizializzazione hardware | Garantisce uno stato di spegnimento sicuro anche se il display non si inizializza |
| Buffer da 1 KB sullo stack per i chunk di lettura/scrittura flash | Nessuna allocazione sull'heap; sicuro anche nel caso peggiore di heap ESP32 frammentato nel contesto factory |
| Le voci SD sono sempre visibili indipendentemente dal probe dei file | L'operatore può inserire una scheda SD dopo essere entrato nel recovery senza rieseguire il rilevamento |
| L'area di tocco è larga quanto tutta la colonna (80 px), non il cerchio disegnato (40 px) | È più facile toccare con precisione sotto stress o senza un posizionamento preciso del dito |
| Timeout non bloccante `button_wait_press(100ms)` | Mantiene reattivo il polling dell'encoder: un blocco più lungo perderebbe i tick dell'encoder |
| Rinomina il file sorgente in `.ok` / `.bad` dopo il flash | Permette all'operatore di distinguere un file di aggiornamento già usato da uno nuovo senza un PC |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` obbligatorio | L'app factory scrive intenzionalmente nella regione pre-partizione; è uno strumento di recovery privilegiato |
| I log SD rumorosi vengono silenziati a runtime tramite `factory_log_silence_sd_stack()` | Le build di debug alzano il limite di log di sdkconfig a INFO, rendendo verbose la pila SD: silenziarli mantiene l'output del log factory concentrato sulla logica di recovery |
