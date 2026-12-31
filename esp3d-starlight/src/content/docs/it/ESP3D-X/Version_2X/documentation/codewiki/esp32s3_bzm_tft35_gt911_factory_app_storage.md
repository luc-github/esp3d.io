---
title: "esp32s3_bzm_tft35_gt911_factory_app_storage"
---

# esp32s3_bzm_tft35_gt911_factory_app_storage

Driver di memoria della scheda SD per l'applicazione factory/recovery ESP32-S3 BZM TFT3.5" GT911. Questo modulo fornisce l'unico punto di accesso alla memoria esterna utilizzato dall'app factory per montare la scheda SD tramite SPI, leggere da essa il firmware e i file binari delle risorse dell'interfaccia, e smontarla in modo pulito dopo ogni operazione.

---

## Panoramica

Il modulo di memoria è un sottosistema a file singolo (`sdcard.c`) che racchiude lo stack ESP-IDF `sdspi_host` + `esp_vfs_fat` in due operazioni semplici: **montaggio** e **smontaggio**. È volutamente minimale: tutta la logica applicativa (individuazione dei file, scritture OTA, flash del firmware nelle partizioni) risiede nel modulo principale dell'app factory. Questo modulo possiede solo il ciclo di vita del bus SPI e il punto di montaggio FAT-VFS.

### Caratteristiche principali

| Proprietà | Valore |
|---|---|
| Interfaccia | SPI (`sdspi_host`) |
| Filesystem | FAT tramite `esp_vfs_fat` |
| Punto di montaggio | Definito da `SD_MOUNT_POINT` in `hw_config.h` |
| File aperti max | 4 |
| Formattazione automatica in caso di errore | Disabilitata |
| Controllo dello stato del disco | Abilitato |
| Chiusura del bus SPI allo smontaggio | **No** — il bus viene mantenuto attivo per non interferire con il display TFT |

---

## Architettura

Il modulo di memoria si trova all'interno del livello dell'applicazione factory, un livello sotto la logica di orchestrazione principale e un livello sopra i driver SPI / FAT di ESP-IDF.

```mermaid
graph TD
    subgraph Factory_Application ["Applicazione di fabbrica - esp32s3_bzm_tft35_gt911_factory_app"]
        MAIN["main.c\n(orchestratore dell'app)"]
        STORAGE["sdcard.c\n← questo modulo →\nsdcard_mount()\nsdcard_unmount()"]
        DISPLAY["gfx.c + st7796.c\n(display)"]
        INPUT["buttons.c + encoder.c\ntouch.c + buzzer.c\n(input)"]
    end

    subgraph ESP_IDF_Drivers ["Driver ESP-IDF"]
        SPI_DRV["spi_master / sdspi_host"]
        FAT_DRV["esp_vfs_fat\nsdmmc_cmd"]
        VFS["POSIX VFS\n(fopen / fread / fclose)"]
    end

    SD_HW["Scheda SD\n(SPI)"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    STORAGE --> SPI_DRV
    STORAGE --> FAT_DRV
    FAT_DRV --> VFS
    SPI_DRV --> SD_HW
    MAIN -->|"fopen / fread / fwrite\nvia VFS"| VFS
```

### Posizione del modulo nella gerarchia della scheda

```mermaid
graph LR
    BSP["esp32s3_bzm_tft35_gt911_bsp\n(board_init, LVGL, touch)"]
    FACTORY["esp32s3_bzm_tft35_gt911\n_factory_app"]
    MAIN_MOD["_factory_app_main"]
    DISPLAY_MOD["_factory_app_display"]
    INPUT_MOD["_factory_app_input"]
    STORAGE_MOD["_factory_app_storage ◄"]
    TOOLS_MOD["_factory_app_tools"]

    FACTORY --> MAIN_MOD
    FACTORY --> DISPLAY_MOD
    FACTORY --> INPUT_MOD
    FACTORY --> STORAGE_MOD
    FACTORY --> TOOLS_MOD
    BSP -.->|"BSP in esecuzione normale\n(binario separato)"| FACTORY
```

---

## Relazioni tra i componenti

```mermaid
classDiagram
    class sdcard_storage {
        -sdmmc_card_t* card
        -bool spi_bus_inited
        +sdcard_mount() esp_err_t
        +sdcard_unmount() void
    }

    class hw_config {
        <<header>>
        +SD_MOSI : gpio_num_t
        +SD_MISO : gpio_num_t
        +SD_CLK  : gpio_num_t
        +SD_CS   : gpio_num_t
        +SD_SPI_HOST : spi_host_device_t
        +SD_FREQ_KHZ : int
        +SD_MOUNT_POINT : const char*
    }

    class factory_app_main {
        +probe_sd_files()
        +action_sd_update()
        +action_sd_update_res()
    }

    class esp_vfs_fat {
        <<ESP-IDF>>
        +esp_vfs_fat_sdspi_mount()
        +esp_vfs_fat_sdcard_unmount()
    }

    class sdspi_host {
        <<ESP-IDF>>
        +spi_bus_initialize()
        +SDSPI_HOST_DEFAULT()
        +SDSPI_DEVICE_CONFIG_DEFAULT()
    }

    sdcard_storage ..> hw_config : legge la configurazione dei pin
    sdcard_storage --> esp_vfs_fat : monta il filesystem FAT
    sdcard_storage --> sdspi_host : inizializza il bus SPI
    factory_app_main --> sdcard_storage : chiama mount / unmount
    factory_app_main ..> esp_vfs_fat : usa VFS (fopen/fread)
```

---

## Riferimento API

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

Monta la scheda SD in `SD_MOUNT_POINT` tramite SPI.

**Comportamento:**

1. Restituisce `ESP_OK` immediatamente se è già montata — guardia idempotente tramite `card != NULL`.
2. Inizializza il bus SPI (`spi_bus_initialize`) una sola volta — protetto da `spi_bus_inited`; le chiamate successive saltano questo passaggio.
3. Configura il dispositivo SDSPI con `SD_CS` e `SD_SPI_HOST`.
4. Monta tramite `esp_vfs_fat_sdspi_mount` con la seguente politica:
   - `format_if_mount_failed = false` — non formatta mai la scheda in modo distruttivo
   - `max_files = 4`
   - `disk_status_check_enable = true`
5. Stampa le informazioni sulla scheda su `stdout` quando `FACTORY_LOG_LEVEL` è diverso da zero.

**Restituisce:** `ESP_OK` in caso di successo, oppure il primo errore `esp_err_t` derivante dall'inizializzazione del bus SPI o dal montaggio FAT.

**Gestione degli errori:** Gli errori vengono registrati con `ESP_LOGE` (sempre visibili). Chi chiama la funzione controlla il valore restituito e mostra i messaggi di stato all'utente tramite il modulo di visualizzazione.

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

Smonta la scheda SD e rilascia il livello FAT, ma **conserva deliberatamente il bus SPI**.

**Comportamento:**

1. Nessuna operazione se `card == NULL`.
2. Chiama `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` e reimposta `card = NULL`.
3. **Non** chiama `spi_bus_free`: questo è intenzionale per evitare conflitti con il driver del display TFT ST7796 che condivide o dipende dallo stesso stato della periferica SPI. Il bus resta disponibile per il riutilizzo nella successiva chiamata a `sdcard_mount`.

---

## Stato statico

| Variabile | Tipo | Scopo |
|---|---|---|
| `card` | `sdmmc_card_t *` | Handle restituito da `esp_vfs_fat_sdspi_mount`; `NULL` quando la scheda è smontata |
| `spi_bus_inited` | `bool` | Impedisce la doppia inizializzazione del bus SPI tra cicli di mount/unmount ripetuti |

Entrambe le variabili sono statiche a livello di file, il che rende l'intero modulo un singleton: adatto a questa applicazione factory a singolo task.

---

## Flusso dei dati

### Sequenza di mount

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant SPIDRV as spi_master
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_mount()
    alt già montata (card != NULL)
        STORE-->>MAIN: ESP_OK (no-op)
    else primo montaggio / rimontaggio dopo lo smontaggio
        alt bus SPI non ancora inizializzato
            STORE->>SPIDRV: spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)
            SPIDRV-->>STORE: ESP_OK / errore
        end
        STORE->>FATDRV: esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, host, slot, mount_cfg, &card)
        FATDRV-->>STORE: ESP_OK / errore
        STORE-->>MAIN: ESP_OK / errore
    end
```

### Sequenza di smontaggio

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_unmount()
    alt card != NULL
        STORE->>FATDRV: esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)
        FATDRV-->>STORE: (void)
        STORE->>STORE: card = NULL
        Note over STORE: spi_bus_inited resta true\nIl bus SPI resta attivo
    end
    STORE-->>MAIN: (void)
```

---

## Pattern di utilizzo nella Factory App

La scheda SD non viene mai mantenuta montata permanentemente. Ogni consumatore in `main.c` segue lo stesso pattern **montaggio → utilizzo → smontaggio**:

```mermaid
flowchart TD
    START([Azione dell'utente / avvio])
    PROBE["probe_sd_files()"]
    FW_UPDATE["action_sd_update()"]
    RES_UPDATE["action_sd_update_res()"]

    MOUNT["sdcard_mount()"]
    CHECK{Montaggio OK?}
    USE["fopen / fread / fwrite\n(POSIX tramite VFS)"]
    UNMOUNT["sdcard_unmount()"]
    ERR["Mostra errore sul display\nColore ROSSO"]

    START --> PROBE & FW_UPDATE & RES_UPDATE
    PROBE & FW_UPDATE & RES_UPDATE --> MOUNT
    MOUNT --> CHECK
    CHECK -- No --> ERR
    CHECK -- Sì --> USE
    USE --> UNMOUNT
```

### Riepilogo dei chiamanti

| Chiamante in `main.c` | Quando viene invocato | Scopo |
|---|---|---|
| `probe_sd_files()` | All'avvio e dopo qualsiasi operazione di flash non riuscita | Rileva la presenza di `esp3dfw.bin` / `ui_resources.bin` per abilitare o disattivare (in grigio) le voci del menu |
| `action_sd_update()` | L'utente seleziona "SD → app0" o "SD → app1" | Legge `esp3dfw.bin` e lo scrive nella partizione OTA di destinazione in blocchi da 1 KB tramite `esp_ota_write`; chiama `sdcard_unmount` al termine, sia in caso di successo che di errore |
| `action_sd_update_res()` | L'utente seleziona "SD → resources" | Legge `ui_resources.bin` e lo scrive direttamente nella partizione dati `ui_resources` tramite `esp_partition_write`; convalida l'intestazione di build di 16 byte prima del flash |

---

## Flusso del processo di flash

Questo diagramma mostra come il modulo di archiviazione partecipa al flusso completo di aggiornamento del firmware:

```mermaid
flowchart TD
    A([L'utente seleziona l'aggiornamento SD]) --> B["sdcard_mount()"]
    B --> C{Montaggio OK?}
    C -- No --> D["Mostra lo stato 'No SD card!'"]
    C -- Sì --> E["fopen(esp3dfw.bin)"]
    E --> F{File trovato?}
    F -- No --> G["Mostra lo stato 'No esp3dfw.bin!'"]
    G --> H["sdcard_unmount()"]
    F -- Sì --> I["Valida dimensione file\nvs dimensione partizione"]
    I --> J{Dimensione valida?}
    J -- No --> K["Mostra lo stato 'Invalid size!'\nsdcard_unmount()"]
    J -- Sì --> L["esp_ota_begin()"]
    L --> M["Ciclo: fread 1 KB chunk\n→ esp_ota_write\n→ draw_progress()"]
    M --> N{Tutti i byte scritti?}
    N -- errore --> O["esp_ota_abort()\nfclose\nsdcard_unmount()"]
    N -- Sì --> P["esp_ota_end()\nesp_ota_set_boot_partition()"]
    P --> Q["fclose\nRinomina in esp3dfw.ok\nsdcard_unmount()"]
    Q --> R["esp_restart()"]
```

---

## Registrazione dei log

La registrazione dei log in questo modulo segue la convenzione della factory-app:

| Macro | Visibilità | Usata per |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | Solo quando `FACTORY_LOG_LEVEL != 0` | Avanzamento dettagliato: montaggio avviato, percorso montato, smontato |
| `ESP_LOGE(TAG, ...)` | Sempre | Errori fatali: fallimento dell'inizializzazione del bus SPI, fallimento del montaggio |
| `ESP_LOGW(TAG, ...)` | Sempre | Avvisi non fatali: montaggio non riuscito (scheda assente) |

### Silenziamento dello stack SD

All'avvio dell'applicazione, `factory_log_silence_sd_stack()` (in `factory_log.h`) imposta tutti i tag di log del sottosistema SD di ESP-IDF su `ESP_LOG_NONE`:

```
sdmmc, vfs_fat_sdmmc, sdmmc_periph, sdmmc_req,
sdmmc_common, fatfs, sdspi, sd_diskio
```

Questo impedisce che l'output di inizializzazione dettagliato dello stack SD di ESP-IDF intasi la console della factory app. Gli errori provenienti da `sdcard.c` stesso vengono comunque emessi perché usano direttamente `ESP_LOGE` / `ESP_LOGW`: non vengono soppressi dal filtro per tag applicato ai driver SDK.

---

## Decisioni di progettazione

### Bus SPI mantenuto dopo lo smontaggio

Il bus SPI inizializzato per la scheda SD non viene mai liberato, nemmeno dopo `sdcard_unmount`. Questo è documentato direttamente nel sorgente:

> *"Mantieni il bus SPI inizializzato: liberarlo può interferire con lo SPI del TFT. Il bus verrà riutilizzato al prossimo montaggio."*

Anche il driver del display ST7796 (`st7796.c`) nella stessa factory app usa SPI. Chiamare `spi_bus_free` tra un accesso e l'altro alla SD rischia di disturbare la periferica del display. Mantenere il bus è il compromesso corretto in questo contesto factory vincolato e a singolo task, dove non esiste un livello esterno di arbitraggio delle risorse.

### Nessun formato automatico

`format_if_mount_failed = false` garantisce che la factory app non distrugga mai accidentalmente il contenuto della scheda SD. Questo è fondamentale: la scheda SD è tipicamente una scheda del tecnico che può contenere più binari del firmware per schede diverse.

### Montaggio / smontaggio su richiesta

La scheda SD viene montata solo per la durata di ciascuna operazione e immediatamente smontata subito dopo. Questo mantiene il livello FAT inattivo durante il rendering intensivo del display ed evita di lasciare la scheda in uno stato incoerente se la scheda perde alimentazione a metà operazione.

### Protezione di montaggio idempotente

Il controllo `card != NULL` all'inizio di `sdcard_mount` rende la funzione sicura da chiamare più volte senza reinizializzare due volte il livello FAT. Questo è importante perché `probe_sd_files` viene chiamata sia all'avvio sia dopo alcuni percorsi di recupero da errori: chi la chiama non deve tenere traccia dello stato del montaggio.

---

## Configurazione hardware

Tutte le assegnazioni dei pin e i parametri del bus sono centralizzati in `hw_config.h`. Il modulo di storage legge le seguenti costanti:

| Costante | Ruolo |
|---|---|
| `SD_MOSI` | Uscita dati SPI verso la scheda SD |
| `SD_MISO` | Ingresso dati SPI dalla scheda SD |
| `SD_CLK` | Clock SPI |
| `SD_CS` | Chip select della scheda SD (attivo basso) |
| `SD_SPI_HOST` | Identificatore dell'host SPI di ESP-IDF (ad es. `SPI2_HOST`) |
| `SD_FREQ_KHZ` | Frequenza massima del clock SPI per l'accesso alla SD |
| `SD_MOUNT_POINT` | Percorso di montaggio VFS (ad es. `"/sdcard"`) |

Il bus SPI è configurato con `max_transfer_sz = 4096` byte e `SPI_DMA_CH_AUTO` per la selezione automatica del canale DMA.

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [esp32s3_bzm_tft35_gt911_factory_app_main](esp32s3_bzm_tft35_gt911_factory_app_main.md) | Consumatore diretto — chiama `sdcard_mount` / `sdcard_unmount` ed esegue tutte le operazioni di I/O sui file POSIX tramite il VFS |
| [esp32s3_bzm_tft35_gt911_factory_app_display](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Condivide il periferico SPI (ST7796); il progetto intenzionale di mantenimento del bus SPI esiste a causa di questa co-dipendenza |
| [esp32s3_bzm_tft35_gt911_factory_app_input](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Nessuna dipendenza diretta; gli eventi di input innescano in modo indiretto le operazioni SD tramite `main.c` |
| [esp32s3_bzm_tft35_gt911_factory_app_tools](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | Script di flash lato host usati per programmare inizialmente i binari basati su SD; nessuna dipendenza da questo modulo a runtime |
| [esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md) | Pacchetto di supporto della scheda per il firmware di funzionamento normale; non attivo durante l'esecuzione della factory app |

Per il modulo di storage analogo sulle schede che condividono lo stesso pattern di factory app, vedi:
- [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md)
- [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md)

Per il contesto più ampio della factory app (disposizione delle partizioni, interazione con il bootloader, flusso OTA), vedi [`factory_app_technical_doc.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md).
