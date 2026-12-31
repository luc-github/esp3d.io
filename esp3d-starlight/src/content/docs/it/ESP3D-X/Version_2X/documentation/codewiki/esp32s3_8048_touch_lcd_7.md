---
title: "esp32s3_8048_touch_lcd_7"
---

# esp32s3_8048_touch_lcd_7

## Introduzione

Il modulo `esp32s3_8048_touch_lcd_7` è il Board Support Package (BSP) per una scheda LCD capacitiva da 7 pollici 800×480 basata su ESP32-S3. Fornisce tutta l'inizializzazione a livello hardware e gli strumenti di recovery necessari per eseguire il firmware della pulsantiera ESP3D-TFT su questa specifica variante hardware.

A differenza delle schede che usano display SPI, questa scheda pilota il suo pannello attraverso un'**interfaccia RGB parallela** (compatibile ST7262), il che impone un percorso dedicato di sincronizzazione VSYNC per prevenire il tearing del display. La scheda instrada anche il chip-select della scheda SD attraverso un **espansore IO I2C CH422G** invece di un GPIO diretto e **non ha pulsanti fisici, encoder rotativo o buzzer** — l'interazione dell'utente nell'app di recovery di fabbrica avviene interamente tramite touch capacitivo.

Il modulo è composto da tre sotto-moduli:

| Sotto-modulo | Percorso | Scopo |
|---|---|---|
| [Componente BSP](esp32s3_8048_touch_lcd_7_bsp.md) | `components/bsp/` | Inizializzazione hardware: display RGB, touch GT911, integrazione LVGL, patch del pixel clock per l'accesso al FS |
| [App di recovery](esp32s3_8048_touch_lcd_7_factory.md) | `Factory/main/` | Partizione di recovery: flash OTA, aggiornamento delle risorse dell'interfaccia, menu navigabile al touch |
| [Script di build](esp32s3_8048_touch_lcd_7_build_scripts.md) | `build_scripts/` | Matrice delle varianti, automazione della build, generazione delle risorse, pacchettizzazione dell'installer |

---

## Panoramica dell'hardware

| Proprietà | Valore |
|---|---|
| SoC | ESP32-S3 |
| Flash | 8 MB |
| PSRAM | Sì (SPIRAM, usata per i buffer di disegno LVGL) |
| Display | 7 pollici, 800×480, RGB parallelo (ST7262) |
| Touch | GT911 capacitivo, I2C |
| Espansore IO | CH422G (I2C) — CS della scheda SD + linee di reset LCD/touch |
| Scheda SD | SPI (chip-select via CH422G EXIO3) |
| Pulsanti fisici | Nessuno (GPIO_NUM_NC per tutti i pin BTN/ENCODER/BUZZER) |
| Trigger di recovery | Solo software — comando `[ESP444]FACTORY` del firmware principale |

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph esp32s3_8048_touch_lcd_7
        BSP["Componente BSP\n(board_init.c)"]
        FACTORY["App di recovery\n(main.c)"]
        BUILD["Script di build\n(variants.py / common.py)"]
    end

    subgraph Hardware
        LCD["LCD RGB da 7 pollici\n800x480 ST7262"]
        TOUCH["GT911\nTouch I2C"]
        EXPANDER["CH422G\nEspansore IO I2C"]
        SD["Scheda SD\n(SPI via CH422G CS)"]
    end

    subgraph Firmware_Stack
        LVGL["LVGL v8/v9\n(Core 1)"]
        ESP_IDF["ESP-IDF 5.x"]
        MAIN_FW["Firmware principale\n(ESP3D-TFT)"]
    end

    BSP -->|"disp_st7262_configure()"| LCD
    BSP -->|"touch_gt911_configure()"| TOUCH
    BSP -->|"io_ch422g_configure()"| EXPANDER
    EXPANDER -->|"assert CS EXIO3"| SD
    BSP -->|"lv_display_create()"| LVGL
    LVGL -->|"flush sincronizzato VSYNC"| LCD
    MAIN_FW -->|"board_init()"| BSP

    FACTORY -->|"st7262_init()"| LCD
    FACTORY -->|"touch_gt911_configure()"| TOUCH
    FACTORY -->|"io_ch422g_configure()"| EXPANDER
    FACTORY -->|"sdspi_mount()"| SD

    BUILD -->|"idf.py build"| ESP_IDF
    BUILD -->|"generate_resources.py"| MAIN_FW
```

---

## Descrizioni dei sottomoduli

### BSP Component — [`esp32s3_8048_touch_lcd_7_bsp.md`](esp32s3_8048_touch_lcd_7_bsp.md)

Il BSP è il livello di astrazione hardware utilizzato dal firmware principale. Il suo punto di ingresso è `board_init()`, che coordina:

1. **Inizializzazione del display** tramite `disp_st7262_configure()` — configura il pannello RGB parallelo e restituisce un `esp_lcd_panel_handle_t`.
2. **Sincronizzazione VSYNC** — registra `disp_on_vsync_event()` sul driver del pannello RGB; `lvgl_flush_cb` usa una coppia di semafori binari (`sem_gui_ready` / `sem_vsync_end`) per garantire che ogni frame LVGL venga trasferito durante la finestra di blanking sicura.
3. **Controller touch** — `init_touch_controller()` inizializza il bus I2C condiviso, configura l'espansore IO CH422G (attivando SD_CS), poi configura il GT911. `touch_read_cb` converte le coordinate grezze del GT911 nelle coordinate del display LVGL usando `touch_gt911_get_x_max()`/`get_y_max()` perché la risoluzione dichiarata dal GT911 differisce da quella fisica 800×480 del pannello.
4. **Inizializzazione di LVGL** — `init_lvgl()` alloca i buffer di disegno dalla SPIRAM, registra la callback di flush e avvia il timer di tick.
5. **Patch del pixel clock per l'accesso al file system** — `bsp_accessFs()` / `bsp_releaseFs()` riducono il pixel clock RGB durante l'accesso a SD/flash per prevenire contentioni del bus di memoria che potrebbero corrompere il framebuffer RGB.
6. **Eventi di controllo** — registra ID di evento LVGL personalizzati tramite `control_events_init()`.

Distinzione chiave rispetto alle schede con display SPI: il driver RGB gestisce uno scan-out DMA continuo, quindi la callback di flush non può scrivere i pixel in un momento qualsiasi — deve attendere il VSYNC.

---

### App factory — [`esp32s3_8048_touch_lcd_7_factory.md`](esp32s3_8048_touch_lcd_7_factory.md)

La partizione factory/recovery viene eseguita quando il firmware principale emette un comando `[ESP444]FACTORY`. Poiché questa scheda non ha un pulsante di boot hardware, **non esiste un hook del bootloader personalizzato**: il firmware principale salva un backup di `otadata` in un settore flash riservato (a `0xB000`) prima di portare la partizione di boot su factory; l'app factory la ripristina all'avvio tramite `restore_otadata_from_backup()`.

L'app factory implementa un **menu navigabile tramite touch** con pulsanti virtuali a schermo (Su ↑ / Giù ↓ / OK ✓) disegnati mediante un livello grafico bare-metal (`gfx.c` su `st7262.c`). La navigazione funziona anche tramite encoder rotativo e pulsanti fisici, ma su questa scheda sono collegati a `GPIO_NUM_NC` — il codice resta portabile per le varianti hardware che montano quei componenti.

Recovery actions:
- **Boot app0 / app1** — imposta la partizione di boot OTA e riavvia.
- **SD → app0 / app1** — trasferisce `esp3dfw.bin` dalla scheda SD alla flash usando `esp_ota_begin/write/end`.
- **SD → resources** — cancella e scrive `ui_resources.bin` nella partizione `ui_resources`.

Una **funzione di snapshot** facoltativa (`ENABLE_SNAPSHOT`) acquisisce i dati grezzi del framebuffer RGB565 sulla scheda SD per il debug visivo.

---

### Script di build — [`esp32s3_8048_touch_lcd_7_build_scripts.md`](esp32s3_8048_touch_lcd_7_build_scripts.md)

Gli script di build definiscono la matrice completa delle varianti per questa scheda e coordinano l'intera pipeline di build:

- **`variants.py`** — definisce `VARIANTS` (firmware regolare) e `FACTORY_VARIANTS` (partizione di recovery), ciascuno con i flag CMake, la directory di lavoro e il percorso di output della build. La scheda supporta solo flash da 8 MB; i trasporti includono WiFi + socket-client e seriale (niente Bluetooth — nessun BT sicuro per la PSRAM in questa variante).
- **`common.py`** — implementa `build_variant()` che: genera le risorse dell'interfaccia (`generate_resources.py`), esegue `idf.py build`, copia gli artefatti di fabbrica (bootloader, tabella delle partizioni), copia `ui_resources_*.bin` nella directory dell'installer, impacchetta `ui_resources_kit` destinato all'utente e genera la flash map.
- **`build_one.py`** — punto di ingresso CLI per la build di una singola variante con nome.

La patch del pixel clock `bsp_accessFs` / `bsp_releaseFs` e l'assenza di un hook per il bootloader personalizzato sono riflessi nei flag CMake: `ENABLE_CUSTOM_BOOT_LOADER` è **OFF** per questa scheda.

---

## Diagramma d'interazione dei componenti

```mermaid
sequenceDiagram
    participant MainFW as Firmware principale
    participant BSP as board_init.c
    participant ST7262 as Display RGB
    participant I2C as Bus I2C
    participant GT911 as Touch GT911
    participant CH422G as Espanditore CH422G
    participant LVGL as Motore LVGL
    participant SD as Scheda SD

    MainFW->>BSP: board_init()
    BSP->>ST7262: disp_st7262_configure()
    BSP->>I2C: bus_i2c_init()
    BSP->>CH422G: io_ch422g_configure() [asserisce SD_CS]
    CH422G-->>SD: CS basso - SD selezionata
    BSP->>GT911: touch_gt911_configure()
    BSP->>LVGL: lv_init() + lv_display_create()
    BSP->>ST7262: registra callback VSYNC

    loop Ogni frame LVGL
        LVGL->>BSP: lvgl_flush_cb(area, px_map)
        BSP->>BSP: xSemaphoreGive(sem_gui_ready)
        ST7262->>BSP: disp_on_vsync_event() [ISR]
        BSP->>BSP: xSemaphoreGive(sem_vsync_end)
        BSP->>ST7262: esp_lcd_panel_draw_bitmap()
        BSP->>LVGL: lv_display_flush_ready()
    end

    loop Ogni 10 ms
        LVGL->>BSP: touch_read_cb()
        BSP->>GT911: touch_gt911_read()
        GT911-->>BSP: valori grezzi (x, y)
        BSP->>BSP: riscalaggio alle coordinate del display
        BSP-->>LVGL: LV_INDEV_STATE_PRESSED / RELEASED
    end

    MainFW->>BSP: bsp_accessFs() [FS I/O]
    BSP->>ST7262: set_pclk(LOW) + delay
    MainFW->>SD: lettura/scrittura
    MainFW->>BSP: bsp_releaseFs()
    BSP->>ST7262: set_pclk(NORMAL)
```

---

## Decisioni di progettazione chiave

### Interfaccia RGB parallela + sincronizzazione VSYNC

Il pannello ST7262 usa un'interfaccia RGB parallela gestita dalla periferica LCD dell'ESP32-S3 in modalità DMA continua. A differenza dei pannelli SPI in cui la trasmissione è completamente controllata dal software, il DMA RGB funziona in modo indipendente. Scrivere i pixel nel momento sbagliato rispetto allo scan-out causa tearing visibile. Il BSP usa una coppia di semafori binari: `lvgl_flush_cb` segnala `sem_gui_ready` prima che il driver del pannello possa bloccare la finestra di scrittura, e `disp_on_vsync_event` (ISR) segnala `sem_vsync_end` per rilasciare il flush quando si apre la finestra sicura.

### Espansore IO CH422G per SD_CS

Il chip-select della scheda SD non è un GPIO libero su questa scheda — è instradato attraverso `EXIO3` dell'espansore I2C CH422G presente sulla scheda. Sia il BSP sia l'app di recovery devono inizializzare l'espansore e portare `EXIO3` a livello basso prima di qualsiasi accesso alla SD. La costante `CH422G_INITIAL_OUTPUT = 0x2E & ~(1<<3)` è lo stato del fornitore noto funzionante con EXIO3 forzato a basso. Questo valore **deve rimanere identico** tra `board_init.c` e il `main.c` dell'app di recovery.

### Patch del pixel clock per l'accesso al FS

Il DMA SD/flash e il DMA RGB simultanei competono per il bus di memoria dell'ESP32-S3. Per prevenire la corruzione del framebuffer RGB, `bsp_accessFs()` riduce il pixel clock a una frequenza più bassa sicura prima di qualsiasi chiamata al filesystem e `bsp_releaseFs()` la ripristina successivamente. Il ritardo (`DISPLAY_PATCH_FS_DELAY_MS`) consente al pannello di risincronizzarsi al nuovo clock. Questo meccanismo è assente nelle schede con display SPI.

### Navigazione dell'app di recovery solo al touch

Tutti i pin di input fisici (pulsanti, encoder, buzzer) sono `GPIO_NUM_NC`. I driver di input dell'app di recovery (`buttons.c`, `encoder.c`, `buzzer.c`) proteggono ogni operazione GPIO con controlli `GPIO_IS_VALID_GPIO()` e non eseguono alcuna operazione sui pin non validi. Il menu della factory si naviga esclusivamente toccando le icone dei pulsanti virtuali a schermo — le loro aree touch usano come confini i punti medi tra i centri delle icone invece di terzi uguali della larghezza dello schermo, così le icone raggruppate in orientamento orizzontale vengono mappate correttamente.

### Nessun hook del bootloader personalizzato

Le schede con pulsanti fisici (ad es. `pibot_pendant_v1_0`) rilevano un pulsante tenuto premuto all'avvio in un hook del bootloader personalizzato per entrare nella recovery. Questa scheda non ha pulsanti, quindi la recovery viene attivata solo dal comando `[ESP444]FACTORY` del firmware principale. Il firmware principale scrive un backup di `otadata` nel settore `0xB000` prima di riavviare nella factory; l'app di recovery lo ripristina all'avvio, così spegnendo dal menu di recovery si torna allo slot OTA corretto.

---

## Relazione con gli altri moduli di scheda

Questa scheda condivide la sua architettura BSP con altre schede RGB parallele basate su ESP32-S3 nel repository:

| Scheda | Interfaccia display | bsp_accessFs | CH422G | Bootloader personalizzato |
|---|---|---|---|---|
| `esp32s3_8048_touch_lcd_7` | RGB parallelo | ✅ | ✅ | ❌ |
| `esp32s3_8048s043c` | RGB parallelo | ✅ | ✅ | ❌ |
| `esp32s3_8048s050c` | RGB parallelo | ✅ | ✅ | ❌ |
| `esp32s3_8048s070c` | RGB parallelo | ✅ | ✅ | ❌ |
| `pibot_pendant_v1_0` | SPI (ILI9341) | ❌ | ❌ | ✅ |

Il livello dei driver hardware (`disp_st7262`, `touch_gt911`, `io_ch422g`, `bus_i2c`) è condiviso tra le schede tramite `hardware/common/drivers/` e `hardware/drivers_video_rgb/` — vedi la documentazione del modulo [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md).

Il sistema di build del firmware principale, la piattaforma core e il framework dell'interfaccia sono documentati in [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md), [UI_Framework_&_Screens](UI_Framework_and_Screens.md) e [Build_&_Development_Tools](Build_and_Development_Tools.md).
