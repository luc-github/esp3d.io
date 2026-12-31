---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app

## Introduzione

`esp32s3_zx3d50ce02s_usrc_4832_factory_app` è il **firmware di fabbrica/ripristino** per la scheda **ESP32-S3 ZX3D50CE02S-USRC-4832**, un modulo display 480×320 pilotato tramite bus parallelo 8080/i80 (pannello ST7796) con un controller touch capacitivo FT5x06 su I2C.

Questa applicazione viene eseguita dalla **partizione di fabbrica** (uno slot OTA dedicato e protetto) e fornisce un ambiente di ripristino minimale e autonomo. A differenza della maggior parte delle altre schede della raccolta Board Support Package, **questa scheda non ha pulsanti fisici, nessun encoder rotativo e nessun buzzer** (tutti questi pin sono `GPIO_NUM_NC`). La navigazione avviene interamente tramite touch, mediante tre pulsanti virtuali a schermo disegnati nella parte inferiore dello schermo. Tutti i driver non fanno nulla silenziosamente quando i loro pin sono `GPIO_NUM_NC`, quindi la struttura del codice resta identica a quella delle schede dotate fisicamente di questi componenti.

### Scopo

| Obiettivo | Meccanismo |
|------|-----------|
| **Ripristino OTA all'avvio** | Legge il backup all'offset di flash `0xB000`, lo riscrive in `otadata` a `0x10000`, poi cancella il backup in modo che venga eseguito una sola volta |
| **Aggiornamento del firmware** | Flasha `esp3dfw.bin` dalla scheda SD in `app0` o `app1` usando `esp_ota_begin/write/end` |
| **Aggiornamento delle risorse** | Flasha `ui_resources.bin` dalla scheda SD direttamente nella partizione dati `ui_resources` |
| **Selezione dell'avvio** | Chiama `esp_ota_set_boot_partition()` e `esp_restart()` per selezionare `app0` o `app1` |

### Note specifiche della scheda

- **Ingresso**: esclusivamente tramite il comando software `[ESP444]FACTORY` inviato dal firmware principale — non esiste alcun pulsante fisico per tenere premuto il reset.
- **Nessun bootloader personalizzato**: `ENABLE_CUSTOM_BOOT_LOADER` è disabilitato. Il file `esp444.cpp` del firmware principale gestisce direttamente il backup di `otadata` e il cambio di partizione.
- **Linea di reset condivisa**: `TFT_RST_PIN` esegue il reset fisico sia del pannello ST7796 sia del controller touch FT5x06. `touch_init()` **deve** essere eseguito dopo `st7796_i80_init()`, non prima.
- **Trasferimenti i80 asincroni**: a differenza delle schede SPI o RGB parallele, il driver i80 ST7796 usa una coda di trasferimenti in stile DMA. Un semaforo binario sincronizza il layer GFX con la callback ISR di completamento del flush del pannello.

---

## Panoramica dell'architettura

L'applicazione di fabbrica è un'**applicazione ESP-IDF bare-metal**: nessun LVGL, nessuna astrazione del sistema operativo oltre alle primitive di FreeRTOS. Una libreria grafica leggera e personalizzata (`gfx`) basata direttamente sul driver del pannello ST7796 i80 disegna un menu navigabile con il touch. Un helper OTA gestisce il flash del firmware e delle risorse dalla scheda SD.

```mermaid
graph TD
    A[app_main] --> B[restore_otadata_from_backup]
    A --> C[st7796_i80_init\nDriver del display]
    A --> D[gfx_init\nLivello grafico]
    A --> E[touch_init\nFT5x06 tramite I2C]
    A --> F[buttons_init / encoder_init / buzzer_init\nTutte no-op su questa scheda]
    A --> G[probe_sd_files\nRileva FW + RES su SD]
    A --> H[draw_menu\nRendering iniziale]
    A --> I[Ciclo principale degli eventi]

    I --> J[encoder_read - no-op]
    I --> K[button_wait_press - no-op]
    I --> L[touch_read + touch_hint_hit_test]
    I --> M{dispatch_button}

    M --> N[menu_move\nUpdate selection]
    M --> O[execute_selected_action]

    O --> P[action_boot_partition\napp0 or app1]
    O --> Q[action_sd_update\nFirmware OTA flash]
    O --> R[action_sd_update_res\nResources flash]

    Q --> S[sdcard_mount]
    Q --> T[esp_ota_begin / write / end]
    R --> S
    R --> U[esp_partition_erase + write]

    P --> V[esp_ota_set_boot_partition + esp_restart]
    Q --> V
    R --> V
```

### Diagramma d'interazione dei componenti

```mermaid
graph LR
    subgraph Factory App
        MAIN[main.c\nMenu & OTA orchestration]
        GFX[gfx.c\nGraphics primitives]
        ST7796[st7796_i80.c\nDisplay driver wrapper]
        TOUCH[touch.c\nFT5x06 wrapper]
        BUTTONS[buttons.c\nGPIO buttons - no-op]
        ENCODER[encoder.c\nPCNT encoder - no-op]
        BUZZER[buzzer.c\nBit-bang buzzer - no-op]
        SDCARD[sdcard.c\nSPI SD card]
        FLOG[factory_log.h\nDebug log gate]
    end

    subgraph Driver hardware condivisi
        DRV_ST7796[disp_st7796_i80\nhardware/drivers_video_i80]
        DRV_TOUCH[touch_ft5x06\nhardware/common/drivers]
        DRV_I2C[bus_i2c\nhardware/common/drivers]
    end

    subgraph API di ESP-IDF
        OTA[esp_ota_ops]
        PART[esp_partition]
        FLASH[esp_flash]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> SDCARD
    MAIN --> FLOG
    MAIN --> OTA
    MAIN --> PART
    MAIN --> FLASH
    GFX --> ST7796
    ST7796 --> DRV_ST7796
    TOUCH --> DRV_TOUCH
    TOUCH --> DRV_I2C
```

---

## Sottomoduli

### 1. Logica dell'applicazione principale
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md)**

Coordina l'intera sessione di recupero:
- `app_main()` — sequenza di inizializzazione, rilevamento delle partizioni, costruzione del menu, event loop
- `restore_otadata_from_backup()` — ripristina lo stato OTA dal backup nella flash all'avvio
- `action_boot_partition()` / `action_sd_update()` / `action_sd_update_res()` — handler delle azioni del menu con visualizzazione dell'avanzamento
- Rendering completo del menu: `draw_menu`, `draw_menu_item`, `draw_header`, `draw_footer_zone`, icone dei pulsanti virtuali in pixel-art
- Touch hit-test per la barra dei pulsanti virtuali: `touch_hint_hit_test()`
- Sottosistema di snapshot opzionale (`snapshot_take`, `snapshot_check`) controllato da `ENABLE_SNAPSHOT`
- `factory_log.h` — gate `FACTORY_LOGD` a tempo di compilazione e silenziatore dello stack SD (`factory_log_silence_sd_stack`)

### 2. Display
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)**

Tutte le primitive grafiche e l'interfaccia hardware ST7796 i80:
- `gfx.c` — renderer a buffer di righe senza framebuffer: cancellazione, riempimento, linee orizzontali/verticali, rettangoli, testo bitmap 8×16, cattura opzionale di snapshot `.raw` sulla scheda SD
- `st7796_i80.c` — wrapper leggero sul componente condiviso `disp_st7796_i80`; semaforo binario per la sincronizzazione dei trasferimenti asincroni; byte-swap per riga (big-endian GFX → ordine nativo del pannello) in un buffer statico `scratch[]`

### 3. Input
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md)**

Tutte le sorgenti di input fisiche e virtuali — tutte con comportamento no-op su questa scheda:
- `buttons.c` — polling GPIO con debounce di 50 ms; salta `gpio_config()` se tutti i pin sono `GPIO_NUM_NC`
- `encoder.c` — decodificatore a quadratura basato su PCNT (4 impulsi per scatto, limite ±1000, filtro glitch di 1000 ns); salta l'inizializzazione PCNT quando i pin dell'encoder sono `GPIO_NUM_NC`
- `touch.c` / `touch.h` — wrapper di polling I2C per FT5x06; `TOUCH_X_MAX`/`TOUCH_Y_MAX` fissi; coordinate riscalate sui pixel dello schermo; nessun reset indipendente (`TFT_RST_PIN` condiviso)
- `buzzer.c` — onda quadra in bit-bang a 2700 Hz / 40 ms con `esp_rom_delay_us`; salta `gpio_config()` quando il pin del buzzer è `GPIO_NUM_NC`

### 4. Archiviazione
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md)**

Accesso alla scheda SD SPI per il firmware e i file di risorse:
- `sdcard.c` — monta la SD con `esp_vfs_fat_sdspi_mount()` in `/sdcard`; mantiene il bus SPI tra i cicli di smontaggio; mount idempotente (restituisce `ESP_OK` se è già montata)

### 5. Strumenti di sviluppo
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md)**

Utilità Python per la produzione e lo sviluppo:
- `flash_all.py` — flash dell'intera scheda (modalità `--recovery` / `--full` / `--fw`); rileva automaticamente la porta e l'offset di fabbrica dal CSV
- `flash_factory.py` — flash di fabbrica di una singola partizione con rilevamento automatico del CSV
- `generate_font/generate_font.py` — generatore di sorgente C per font bitmap (basato su Pillow, TTF → `font8x16.c/.h`)
- `raw2png/snap2png.py` — converte i file snapshot `.raw` RGB565 in PNG per l'ispezione visiva

---

## Avvio e flusso OTA

```mermaid
sequenceDiagram
    participant MF as Firmware principale
    participant Flash as Memoria flash
    participant FA as App di fabbrica
    participant SD as Scheda SD

    MF->>Flash: Scrive il backup dell'otadata in 0xB000
    MF->>Flash: esp_ota_set_boot_partition(factory)
    MF->>MF: esp_restart()

    note over FA: ESP32-S3 avvia la partizione di fabbrica
    FA->>Flash: restore_otadata_from_backup()
    note over Flash: Legge 2 voci da 32 byte da 0xB000,<br/>scrive nei settori otadata a 0x10000,<br/>cancella il backup in 0xB000
    FA->>FA: st7796_i80_init() - reset di display e touch condiviso
    FA->>FA: gfx_init() + touch_init()
    FA->>SD: probe_sd_files() - rileva esp3dfw.bin + ui_resources.bin
    FA->>FA: draw_menu()

    loop Ciclo eventi
        alt Touch: viene toccato il pulsante virtuale Su/Giù/OK
            FA->>FA: draw_button_hint_pressed() + buzzer_beep_short()
            FA->>FA: dispatch_button(vbtn)
        else Encoder ruotato
            FA->>FA: menu_move()
        end

        alt SD Update (firmware) selezionato
            FA->>SD: sdcard_mount() + fopen(esp3dfw.bin)
            FA->>FA: draw_flashing_screen()
            FA->>Flash: esp_ota_begin/write (chunk da 1 KB) /end
            FA->>Flash: esp_ota_set_boot_partition(app0 or app1)
            FA->>SD: rinomina esp3dfw.bin → esp3dfw.ok
            FA->>FA: esp_restart()
        else SD Update (risorse) selezionato
            FA->>SD: sdcard_mount() + fopen(ui_resources.bin)
            FA->>Flash: esp_partition_erase_range + esp_partition_write
            FA->>SD: rinomina ui_resources.bin → ui_resources.ok
            FA->>FA: esp_restart()
        else Boot Partition selezionata
            FA->>Flash: esp_ota_set_boot_partition(app0 or app1)
            FA->>FA: esp_restart()
        end
    end
```

---

## Layout della schermata

L'applicazione factory usa il font bitmap 8×16 incorporato su una tela 480×320 divisa in zone fisse:

```
┌──────────────────────────────────────────────────────┐  y=0
│             Recovery v<VERSION>  (CYAN)              │  y=13
│  ──────────────────────────────────────────────────  │  y=40
│  Active: app0 (default)           (YELLOW)           │  y=45
│  SD: FW RES                       (indicators)       │  y=68
│  ──────────────────────────────────────────────────  │  y=88
│                                                      │
│  ┌──────────────────────────────────────────────┐   │  y=94
│  │  Boot app0                   (WHITE)         │   │
│  │► SD -> app0     ◄ selected   (BLUE BOX)      │   │  +34 px each
│  │  SD -> app1                  (GREEN)         │   │
│  │  SD -> resources             (CYAN)          │   │
│  └──────────────────────────────────────────────┘   │
│                                                      │
│  ──────────────────────────────────────────────────  │  STATUS_Y-7
│         Power off to cancel                          │  STATUS_Y
│  ──────────────────────────────────────────────────  │  BTN_HINT_BASE_Y
│      ○↑ (BLUE)    ○↓ (BLUE)    ○✓ (GREEN)           │  y = BTN_HINT_CY
└──────────────────────────────────────────────────────┘  y=320
```

Le zone di rilevamento dei pulsanti virtuali sono divise nei punti intermedi tra i tre centri delle icone (`BTN_HINT_CX1` = center−100, `BTN_HINT_CX2` = center, `BTN_HINT_CX3` = center+100), non in terzi uguali della larghezza dello schermo.

---

## Mappa della memoria flash (questa scheda)

```
Offset     Size      Contents
─────────  ────────  ─────────────────────────────────────────────────────
0x00000    48 KB     Bootloader (standard ESP-IDF, no custom hooks)
0x0B000     4 KB     otadata BACKUP  ← written by main fw, restored+erased here
0x0C000     4 KB     Partition table
0x10000     8 KB     otadata (2 × 4 KB sectors, one per OTA slot)
0x20000    ~6.5 MB   app0  (main firmware, primary OTA slot)
  ...
0x7A0000   ~384 KB   factory  (this recovery application)
  ...                ui_resources  (data partition, size board-specific)
```

> **Critico**: `OTADATA_BACKUP_OFFSET` (`0xB000`) deve corrispondere al valore in `esp444.cpp` del firmware principale. L'accesso diretto alla flash sotto la tabella delle partizioni (`0x0C000`) richiede `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` nello `sdkconfig` della factory — una scelta intenzionale per questo strumento di recupero privilegiato.

## Configurazione della build

| Opzione CMake | Predefinito | Effetto |
|---|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | OFF | ON associa `FACTORY_LOGD` a `ESP_LOGI`; OFF applica `sdkconfig.prod_log` per sopprimere i log interni di ESP-IDF emessi prima di `app_main()` |
| `ENABLE_SNAPSHOT` | OFF | ON abilita la cattura dello schermo in RGB565 grezzo su SD attivata da GPIO0 (solo sviluppo / QA) |
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | **Resta OFF** — nessun pulsante di boot fisico su questa scheda |

---

## Principali decisioni di design

| Decisione | Motivazione |
|----------|-----------|
| Nessun LVGL | Mantiene piccola e autonoma la partizione di factory; evita la catena di init completa di LVGL |
| Livello `gfx` personalizzato | Renderer con line buffer, senza allocazione heap per frame; stesso pattern di tutte le altre factory app del BSP |
| Navigazione solo touch | `BUTTON_n_PIN`, `ENCODER_A/B_PIN`, `BUZZER_PIN` sono tutti `GPIO_NUM_NC`; tre pulsanti virtuali disegnati nella barra inferiore sostituiscono i controlli fisici |
| Ingresso in factory solo software | Nessun hook di bootloader personalizzato (`ENABLE_CUSTOM_BOOT_LOADER=OFF`); `esp444.cpp` del firmware principale gestisce il backup e il cambio di partizione |
| Bus SPI mantenuto tra gli smontaggi | `sdcard_unmount()` non libera il bus SPI per non interferire con altre periferiche SPI; viene riutilizzato in modo trasparente al mount successivo |
| Coordinate massime del touch fissate | `TOUCH_X_MAX`/`TOUCH_Y_MAX` sono costanti fisse anziché rilevate automaticamente; il rilevamento automatico di FT5x06 restituisce valori errati sulla scheda sorella `esp32s3_hmi43v3` |
| Semaforo per la sincronizzazione asincrona i80 | Il semaforo binario parte già concesso; il primo flush procede immediatamente; ogni flush successivo attende la callback DMA precedente prima di sovrascrivere il buffer statico `scratch[]` |

---

## Documentazione correlata

| Documento | Relazione |
|----------|-------------|
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | BSP del firmware principale per questa scheda (LVGL, `board_init`, eventi di controllo) |
| [`esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md`](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) | Script di automazione della build della variante |
| [`display_i80_drivers.md`](display_i80_drivers.md) | Componente hardware condiviso `disp_st7796_i80` utilizzato da `st7796_i80.c` |
| [`touch_drivers.md`](touch_drivers.md) | Componente hardware condiviso `touch_ft5x06` utilizzato da `touch.c` |
| [`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md) | Design di riferimento da cui questa factory app deriva (ILI9341 SPI, pulsanti/encoder/buzzer fisici) |
| [`esp32s3_hmi43v3_factory_app.md`](esp32s3_hmi43v3_factory_app.md) | Scheda sorella: stessa topologia del bus i80, pannello diverso (RM68120) e reset indipendente (espansore IO TCA9554) |
| [`esp32s3_bzm_tft35_gt911_factory_app.md`](esp32s3_bzm_tft35_gt911_factory_app.md) | Layout simile: pannello ST7796, touch GT911 |


## Documenti collegati (approfondimento)

- [esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md)
- [esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md)


## Documenti di design (repository)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
