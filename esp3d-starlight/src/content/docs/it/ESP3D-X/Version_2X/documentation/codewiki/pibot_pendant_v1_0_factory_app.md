---
title: "pibot_pendant_v1_0_factory_app"
---

# pibot_pendant_v1_0_factory_app

## Panoramica

La **PiBot Pendant v1.0 Factory App** è un firmware di recupero autonomo che viene eseguito da una partizione flash `factory` dedicata, completamente indipendente dalle partizioni OTA dell'applicazione principale. Fornisce un menu di recupero navigabile tramite touch e pulsanti che consente agli utenti di:

- **Avviare** dalle partizioni OTA `app0` o `app1`
- **Flash del firmware** da una scheda SD (`esp3dfw.bin`) su una partizione OTA tramite l'API OTA di ESP-IDF
- **Flash delle risorse UI** da una scheda SD (`ui_resources.bin`) nella partizione `ui_resources`
- **Ripristino di otadata** da un backup scritto dal bootloader, in modo che uno spegnimento durante il recupero riportasse sempre alla partizione OTA precedentemente attiva

Questo modulo è volutamente minimale: utilizza driver C leggeri e autonomi (niente LVGL, niente framework esp3d) e comunica direttamente con l'hardware per mantenere la partizione di recupero piccola e affidabile.

> **Moduli correlati:**
> - [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) — il bootloader personalizzato che rileva la pressione prolungata del pulsante di ingresso nel recupero, esegue il backup e cancella `otadata`, e salta a questa factory app
> - [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) — il BSP del firmware principale (basato su LVGL); condivide lo stesso hardware ma è un firmware separato e completo

---

## Panoramica dell'architettura

```mermaid
flowchart TD
    BL["Bootloader personalizzato\n(pibot_pendant_v1_0_bootloader)"]
    FA["App di fabbrica - app_main\npibot_pendant_v1_0_factory_app_main"]
    DISP["Livello display\npibot_pendant_v1_0_factory_app_display"]
    INPUT["Livello input\npibot_pendant_v1_0_factory_app_input"]
    STOR["Livello di archiviazione\npibot_pendant_v1_0_factory_app_storage"]
    TOOLS["Strumenti Python\npibot_pendant_v1_0_factory_app_tools"]

    BL -->|"BTN3 tenuto premuto all'avvio:\nbackup otadata → salto"| FA
    FA --> DISP
    FA --> INPUT
    FA --> STOR
    TOOLS -.->|"distribuzione tramite esptool\n(sviluppo / produzione)"| FA
```

### Contesto del layout delle partizioni

```mermaid
block-beta
    columns 1
    block:FLASH["Flash SPI ESP32 (8 MB)"]:1
        BL2["Bootloader  0x0001000"]
        BK["Backup otadata (raw)  0x000B000"]
        PT["Tabella partizioni  0x000C000"]
        OD["otadata  0x0010000"]
        NVS["nvs"]
        APP0["app0 (ota_0)  0x0020000"]
        APP1["app1 (ota_1)"]
        RES["ui_resources"]
        FS["flashfs"]
        FAC["factory  0x07A0000"]
    end
```

La partizione `factory` si trova a `0x7A0000` nel layout da 8 MB. A ogni accesso alla recovery, il bootloader personalizzato:
1. Legge entrambe le voci `otadata` e le salva identiche in `0xB000` (un settore grezzo esterno a tutte le partizioni), con l'aggiunta della parola magica `0xAA55AA55`
2. Cancella `otadata` per impedire alla ROM di caricare un'app OTA prima che l'app factory possa ripristinarla
3. Salta alla partizione `factory`

All'avvio, `app_main` **ripristina immediatamente** `otadata` dal backup prima di inizializzare qualsiasi hardware, così un ciclo di alimentazione dal menu di recovery riporta sempre all'ultima partizione OTA funzionante conosciuta.

---

## Struttura dei sottomoduli

```mermaid
graph LR
    subgraph pibot_pendant_v1_0_factory_app["Modulo App di fabbrica"]
        MAIN["Applicazione principale\nmain.c\n─────────────────\nSistema menu\nAzioni flash OTA\nRipristino Otadata\nCattura snapshot"]
        DISP["Display\ngfx.c · ili9341.c\n─────────────────\nDriver SPI ILI9341\nLivello GFX software\nCanale snapshot"]
        INPUT["Driver di input\nbuttons.c · encoder.c\ntouch.c\n─────────────────\nPulsanti con debounce\nEncoder PCNT\nTouch FT6336U I²C"]
        STOR["Archiviazione\nsdcard.c\n─────────────────\nMontaggio/smontaggio SD SPI\nScrittura partizione OTA"]
        TOOLS["Strumenti Python\nflash_all.py · flash_factory.py\ngenerate_font.py · snap2png.py\n─────────────────\nScrittura flash · Generazione font\nConversione snapshot"]
    end

    MAIN --> DISP
    MAIN --> INPUT
    MAIN --> STOR
```

| Sotto-modulo | File sorgente | Documentazione |
|---|---|---|
| **Applicazione principale** | `main.c`, `factory_log.h` | [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) |
| **Display** | `gfx.c`, `ili9341.c` | [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) |
| **Driver di input** | `buttons.c`, `encoder.c`, `touch.c/h` | [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) |
| **Archiviazione** | `sdcard.c` | [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md) |
| **Strumenti Python** | `flash_all.py`, `flash_factory.py`, `generate_font.py`, `snap2png.py` | [pibot_pendant_v1_0_factory_app_tools.md](pibot_pendant_v1_0_factory_app_tools.md) |

---

## Flusso di avvio dell'applicazione

```mermaid
sequenceDiagram
    participant BL as Bootloader personalizzato
    participant APP as app_main
    participant FLASH as ESP Flash
    participant DISP as Display ILI9341
    participant SD as Scheda SD

    BL->>FLASH: Leggi l'otadata, scrivi il backup in 0xB000 + magic 0xAA55AA55
    BL->>FLASH: Cancella l'otadata (entrambi i settori)
    BL->>APP: Salta alla partizione factory

    APP->>APP: factory_log_silence_sd_stack()
    APP->>FLASH: restore_otadata_from_backup()
    note right of FLASH: Legge 0xB000, controlla il magic,<br/>ripristina le voci, cancella il backup
    APP->>DISP: ili9341_init() → backlight acceso
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init() [PCNT]
    APP->>APP: touch_init() [FT6336U I²C]
    APP->>APP: buzzer_init()
    APP->>SD: sdcard_mount() → probe dei file FW + RES
    APP->>DISP: draw_menu()

    loop Ciclo principale degli eventi
        APP->>APP: encoder_read() → menu_move()
        APP->>APP: button_wait_press(100ms) → dispatch_button()
        APP->>APP: touch_read() → touch_hint_hit_test() → dispatch_button()
    end
```

---

## Menu di recupero

Il menu viene costruito dinamicamente all'avvio in base alle partizioni flash rilevate e al contenuto della scheda SD:

| Voce di menu | Mostrata quando | Azione |
|---|---|---|
| **Boot app0** | Sempre | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| **Boot app1** | La partizione `app1` esiste | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| **SD → app0** | Sempre | Flasha `esp3dfw.bin` da SD a `app0` tramite l'API OTA |
| **SD → app1** | La partizione `app1` esiste | Flasha `esp3dfw.bin` da SD a `app1` tramite l'API OTA |
| **SD → resources** | Sempre | Flasha `ui_resources.bin` da SD alla partizione `ui_resources` |

### Modello di navigazione

```mermaid
flowchart LR
    BTN1["BTN1 ▲ Su"] --> MoveUp["menu_move(-1)"]
    BTN2["BTN2 ▼ Giù"] --> MoveDown["menu_move(+1)"]
    BTN3["BTN3 ✓ Seleziona"] --> Execute["execute_selected_action()"]
    ENC_CW["Encoder in senso orario"] --> MoveUp
    ENC_CCW["Encoder in senso antiorario"] --> MoveDown
    TOUCH["Tocco sulla barra dei pulsanti virtuali"] --> HitTest["touch_hint_hit_test(x,y)"] --> Dispatch["dispatch_button(vbtn)"]
```

### Ciclo di vita dei file SD

| File SD | Scopo | In caso di successo | In caso di errore |
|---|---|---|---|
| `esp3dfw.bin` | Binario del firmware | Rinominato → `esp3dfw.ok` | Rinominato → `esp3dfw.bad` |
| `ui_resources.bin` | Pacchetto di risorse dell'interfaccia | Rinominato → `ui_resources.ok` | Rinominato → `ui_resources.bad` |

L'approccio con la rinomina fornisce una traccia di controllo chiara: dopo un flash riuscito il file originale viene conservato con estensione `.ok`, quindi reinserendo la stessa scheda SD non si innesca per errore un altro flash.

---

## Decisioni di progettazione principali

### Nessun LVGL / Nessun framework esp3d
L'app factory usa un layer GFX software autonomo (`gfx.c`) che scrive le righe di pixel direttamente sull'ILI9341 tramite polling SPI. Questo mantiene piccola la partizione factory ed evita qualsiasi dipendenza dall'infrastruttura di task di LVGL, che richiede molta memoria heap.

### Protocollo di backup/ripristino di otadata
Il bootloader esegue il backup di `otadata` in un settore flash grezzo all'indirizzo `0xB000` (tra la fine del bootloader e la tabella delle partizioni, all'esterno di tutte le voci di partizione) e lo contrassegna con la parola magica `0xAA55AA55`. L'app factory legge questo backup all'avvio e ripristina `otadata` prima di qualsiasi altra operazione. Vengono mantenuti due invarianti:
- **Sicurezza in caso di spegnimento:** un ciclo di alimentazione durante il recupero riporta alla partizione OTA corretta perché `otadata` viene ripristinata nelle prime righe di `app_main`
- **Ripristino singolo:** dopo il ripristino, il settore di backup viene subito cancellato, così un successivo avvio a freddo dell'app factory non esegue un doppio ripristino

> ⚠️ `OTADATA_BACKUP_OFFSET` (`0xB000`) deve essere **identico** sia in `main.c` sia in `hooks.c`. Quando si esegue il porting su una nuova scheda, ricalcolare questo valore in base alle nuove dimensioni del bootloader e aggiornare entrambi i file insieme.

### Flag di sicurezza per il flash
`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` deve essere impostato nel `sdkconfig` factory. L'app factory cancella il settore di backup `0xB000` — un indirizzo inferiore alla prima voce di partizione — che ESP-IDF rifiuta per impostazione predefinita. Questo è intenzionale: l'app factory è uno strumento di recupero privilegiato che gestisce il flash direttamente.

### Cattura snapshot (`ENABLE_SNAPSHOT`)
Se compilato con `ENABLE_SNAPSHOT`, premendo GPIO0 (il pulsante BOOT fisico) si cattura lo stato corrente dello schermo in un file `.raw` sulla scheda SD. Il layer `gfx.c` scrive tutte le chiamate di disegno sia sul display sia nel file di cattura aperto contemporaneamente (riga per riga mentre il disegno avviene), rendendo possibile catturare schermate durante un'operazione di flash. Lo strumento Python companion `snap2png.py` converte `.raw` → `.png` per la revisione. Consulta [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) per i dettagli sul formato del file.

### Flash del firmware in blocchi da 1 KB
La lettura e la scrittura del flash avvengono in blocchi statici di 1024 byte (`uint8_t buf[1024]`). Questo limita l'uso dello stack, evita di superare i limiti di trasferimento singolo della DMA SPI e consente una visualizzazione incrementale dello stato di avanzamento.

---

## Riferimento alla mappatura dei pin hardware

Tutte le assegnazioni dei pin sono definite in `hw_config.h` (specifiche della scheda, referenziate da ogni driver). Assegnazioni principali per il PiBot Pendant v1.0:

| Gruppo di segnali | Pin | Driver |
|---|---|---|
| TFT SPI (ILI9341) | `TFT_MOSI`, `TFT_CLK`, `TFT_CS`, `TFT_DC`, `TFT_LED` | `ili9341.c` |
| SPI della scheda SD | `SD_MOSI`, `SD_MISO`, `SD_CLK`, `SD_CS` | `sdcard.c` |
| Encoder rotativo | `ENCODER_A_PIN`, `ENCODER_B_PIN` | `encoder.c` (PCNT) |
| Pulsanti | `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` | `buttons.c` (attivo basso, pull-up) |
| Touch I²C | `TOUCH_SDA_PIN`, `TOUCH_SCL_PIN` | `touch.c` (FT6336U, polling) |
| Buzzer | `BUZZER_PIN` | `buzzer.c` (onda quadra bit-bang) |
| Trigger snapshot | `GPIO_NUM_0` (pulsante BOOT) | `main.c` (solo `ENABLE_SNAPSHOT`) |

---

## Grafo delle dipendenze tra i componenti

```mermaid
graph TD
    MAIN["main.c - app_main"]
    ILI["ili9341.c\nDriver display SPI"]
    GFX["gfx.c\nGFX software + snapshot"]
    BTN["buttons.c\nGPIO con debounce"]
    ENC["encoder.c\nQuadratura PCNT"]
    TCH["touch.c\nPolling I²C FT6336U"]
    BUZ["buzzer.c\nOnda quadra bit-bang"]
    SDC["sdcard.c\nMount VFS FAT SPI"]
    LOG["factory_log.h\nGate log in fase di compilazione"]
    HW["hw_config.h\nDefinizioni pin"]

    MAIN --> GFX
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC
    MAIN --> LOG
    GFX --> ILI
    ILI --> HW
    BTN --> HW
    ENC --> HW
    TCH --> HW
    BUZ --> HW
    SDC --> HW
```

---

## Documentazione correlata

- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — Hook personalizzati del bootloader: `is_button_pressed`, `backup_and_erase_otadata`, `beep_confirm`
- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — BSP del firmware principale: LVGL, sistema completo di eventi di controllo, stack di driver di produzione
- [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/) — Note di progettazione della factory e dettagli sul layout delle partizioni
