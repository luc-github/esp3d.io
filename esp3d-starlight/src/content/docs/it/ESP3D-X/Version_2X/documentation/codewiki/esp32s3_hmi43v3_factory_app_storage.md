---
title: "esp32s3_hmi43v3_factory_app_storage"
---

# esp32s3_hmi43v3_factory_app_storage

Driver di memoria per la scheda SD dell'applicazione factory/recovery ESP32-S3 HMI43V3. Questo modulo fornisce l'unico punto di accesso alla memoria esterna: monta la scheda SD tramite SPI, la espone come percorso VFS POSIX e la smonta in modo pulito dopo ogni operazione. Tutta la logica di business (rilevamento dei file, scritture OTA, flash della partizione) risiede nel [modulo principale dell'app factory](esp32s3_hmi43v3_factory_app_main.md); questo modulo possiede solo il ciclo di vita del bus SPI e il punto di mount FAT-VFS.

---

## Panoramica

Il modulo di memoria è un sottosistema a file singolo (`sdcard.c`) che racchiude lo stack ESP-IDF `sdspi_host` + `esp_vfs_fat` in due semplici operazioni: **mount** e **unmount**.

### Caratteristiche principali

| Proprietà | Valore |
|----------|-------|
| Interfaccia | SPI (`sdspi_host`) |
| Filesystem | FAT tramite `esp_vfs_fat` |
| Punto di mount | Definito da `SD_MOUNT_POINT` in `hw_config.h` |
| File aperti max | 4 |
| Auto-format in caso di errore | **Disabilitata** — l'app factory non deve mai formattare una scheda dell'utente |
| Controllo stato del disco | Abilitato |
| Chiusura del bus SPI su unmount | **No** — il bus viene mantenuto attivo tra le operazioni (vedi [Decisioni di design](#decisioni-di-design)) |
| Task RTOS | Nessuno — tutte le operazioni vengono eseguite in modo sincrono nel task principale della factory |

---

## Posizione del modulo nell'app factory

Questo sotto-modulo di memoria è uno dei cinque sotto-moduli che insieme costituiscono [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md):

```mermaid
graph TD
    FACTORY["esp32s3_hmi43v3_factory_app"]

    FACTORY --> MAIN["esp32s3_hmi43v3_factory_app_main\nmain.c - orchestrazione del menu, logica OTA"]
    FACTORY --> DISPLAY["esp32s3_hmi43v3_factory_app_display\ngfx.c + rm68120.c - framebuffer e driver LCD i80"]
    FACTORY --> INPUT["esp32s3_hmi43v3_factory_app_input\ntouch / pulsanti / encoder / buzzer (la maggior parte sono no-op su questa scheda)"]
    FACTORY --> STORAGE["esp32s3_hmi43v3_factory_app_storage\nsdcard.c - mount/unmount della scheda SD SPI"]
    FACTORY --> TOOLS["esp32s3_hmi43v3_factory_app_tools\nflash_all.py / flash_factory.py / strumenti per font e snapshot"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    MAIN -. "fopen / fread / fwrite\nvia POSIX VFS" .-> STORAGE

    style STORAGE fill:#d0e8ff,stroke:#2277cc,color:#000
```

> Solo `main.c` chiama questo modulo. I sottomoduli del display e dell'input non hanno dipendenze dallo storage.

---

## Architettura

```mermaid
graph LR
    subgraph "Applicazione factory (attività principale)"
        MAIN["main.c\napp_main / probe_sd_files\naction_sd_update\naction_sd_update_res"]
    end

    subgraph "esp32s3_hmi43v3_factory_app_storage (sdcard.c)"
        SDMOUNT["sdcard_mount()"]
        SDUNMOUNT["sdcard_unmount()"]
        STATE["Stato del modulo\nsdmmc_card_t *card\nbool spi_bus_inited"]
    end

    subgraph "driver ESP-IDF"
        SPIDRV["spi_bus_initialize()\nSPI_DMA_CH_AUTO"]
        VFSFAT["esp_vfs_fat_sdspi_mount()\nesp_vfs_fat_sdcard_unmount()"]
        SDSPI["driver/sdspi_host\nsdmmc_cmd"]
        POSIX["POSIX VFS\n(fopen / fread / fclose)"]
    end

    subgraph "Hardware"
        SPIBUS["SPI Bus\n(SD_SPI_HOST)"]
        SDCARD["Scheda MicroSD\nFAT32"]
    end

    MAIN -->|"sdcard_mount()"| SDMOUNT
    MAIN -->|"sdcard_unmount()"| SDUNMOUNT
    MAIN -. "fopen / fread tramite VFS" .-> POSIX
    SDMOUNT --> STATE
    SDUNMOUNT --> STATE
    SDMOUNT --> SPIDRV
    SDMOUNT --> VFSFAT
    SDUNMOUNT --> VFSFAT
    VFSFAT --> SDSPI
    VFSFAT --> POSIX
    SPIDRV --> SPIBUS
    SDSPI --> SPIBUS
    SPIBUS --> SDCARD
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
    factory_app_main ..> esp_vfs_fat : usa VFS (fopen / fread)
```

---

## Configurazione hardware

Tutte le assegnazioni GPIO e le costanti di timing sono definite in `hw_config.h` (header specifico della scheda, non fa parte di questo sottomodulo). Questo modulo fa riferimento solo alle seguenti macro:

| Costante | Ruolo |
|----------|------|
| `SD_MOSI` | Output dati SPI verso la scheda SD |
| `SD_MISO` | Input dati SPI dalla scheda SD |
| `SD_CLK` | Clock SPI |
| `SD_CS` | Chip select della scheda SD (attivo basso) |
| `SD_SPI_HOST` | Identificatore host SPI di ESP-IDF (ad es. `SPI2_HOST`) |
| `SD_FREQ_KHZ` | Frequenza massima del clock SPI per l'accesso alla scheda SD in kHz |
| `SD_MOUNT_POINT` | Percorso di mount VFS (ad es. `"/sdcard"`) |

Il bus SPI è configurato con `max_transfer_sz = 4096` byte e `SPI_DMA_CH_AUTO` per la selezione automatica del canale DMA.

> **Contesto della scheda:** sull'HMI43V3 il display RM68120 usa un **bus parallelo i80 a 16 bit**, non SPI. La scheda SD è quindi l'unico dispositivo SPI sul periferico `SD_SPI_HOST`. Vedi [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) per le assegnazioni fisiche dei pin.

### Parametri di mount FAT VFS

| Parametro | Valore | Motivazione |
|-----------|-------|-----------|
| `format_if_mount_failed` | `false` | Non deve mai riformattare silenziosamente la scheda di un tecnico |
| `max_files` | `4` | Sufficiente per il flusso di lavoro di fabbrica (firmware + risorse + handle di riserva) |
| `allocation_unit_size` | `0` | Usa la dimensione del cluster predefinita del filesystem |
| `disk_status_check_enable` | `true` | Abilita la verifica a livello hardware della presenza della scheda |

---

## Riferimento API

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

Monta la scheda SD come VFS FAT in `SD_MOUNT_POINT`.

**Comportamento:**

1. **Protezione idempotente** — se `card != NULL` la funzione restituisce immediatamente `ESP_OK` senza ri-inizializzare nulla.
2. Inizializza il bus SPI alla prima chiamata usando `spi_bus_initialize()` con `SPI_DMA_CH_AUTO`. Nelle chiamate successive (dopo uno smontaggio) il passaggio di inizializzazione viene saltato perché `spi_bus_inited` resta `true`.
3. Configura il dispositivo SDSPI con il pin CS della scheda e la frequenza da `hw_config.h`.
4. Chiama `esp_vfs_fat_sdspi_mount()` per registrare la scheda nella VFS in `SD_MOUNT_POINT`.
5. Quando `FACTORY_LOG_LEVEL` è diverso da zero, stampa la geometria della scheda tramite `sdmmc_card_print_info()`.

**Valori di ritorno:**

| Valore | Significato |
|-------|---------|
| `ESP_OK` | Scheda montata correttamente (o già montata) |
| `ESP_ERR_*` (da `spi_bus_initialize`) | Inizializzazione del bus SPI non riuscita — registrata con `ESP_LOGE` |
| `ESP_ERR_*` (da `esp_vfs_fat_sdspi_mount`) | Montaggio FAT non riuscito (ad esempio scheda assente) — registrato con `ESP_LOGW` |

**Responsabilità del chiamante:** Il valore di ritorno deve sempre essere controllato prima di eseguire qualsiasi I/O su file in `SD_MOUNT_POINT`.

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

Smonta il VFS FAT e azzera l'handle interno della scheda.

**Comportamento:**

1. Se `card == NULL` (non montata), la funzione non fa nulla e termina silenziosamente.
2. Chiama `esp_vfs_fat_sdcard_unmount()` e imposta `card = NULL`.
3. **Non libera il bus SPI.** `spi_bus_inited` resta `true`, così il bus già inizializzato può essere riutilizzato nella successiva chiamata a `sdcard_mount()` senza il costo aggiuntivo della reinizializzazione.

---

## Stato statico

| Variabile | Tipo | Scopo |
|----------|------|---------|
| `card` | `sdmmc_card_t *` | Handle restituito da `esp_vfs_fat_sdspi_mount`; `NULL` quando la scheda non è montata |
| `spi_bus_inited` | `bool` | Impedisce la doppia inizializzazione del bus SPI tra cicli di mount/unmount ripetuti |

Entrambe le variabili sono statiche a livello di file, il che rende il modulo un singleton: adatto a questa applicazione factory a singolo task.

---

## Modello di stato

```mermaid
stateDiagram-v2
    [*] --> UNINITIALIZED : accensione\ncard=NULL, spi_bus_inited=false

    UNINITIALIZED --> BUS_INIT_FAILED : spi_bus_initialize() != ESP_OK
    BUS_INIT_FAILED --> UNINITIALIZED : il chiamante riprova sdcard_mount()

    UNINITIALIZED --> BUS_READY : spi_bus_initialize() == ESP_OK\nspi_bus_inited = true

    BUS_READY --> MOUNT_FAILED : esp_vfs_fat_sdspi_mount() != ESP_OK
    MOUNT_FAILED --> BUS_READY : il chiamante riprova sdcard_mount()

    BUS_READY --> MOUNTED : esp_vfs_fat_sdspi_mount() == ESP_OK\ncard != NULL

    MOUNTED --> MOUNTED : sdcard_mount() chiamato di nuovo\n(restituisce subito ESP_OK)

    MOUNTED --> BUS_READY : sdcard_unmount()\ncard = NULL\nspi_bus_inited resta true

    BUS_READY --> MOUNTED : sdcard_mount() riprovato\n(salta spi_bus_initialize)
```

| Stato | `card` | `spi_bus_inited` |
|-------|--------|-----------------|
| `UNINITIALIZED` | `NULL` | `false` |
| `BUS_READY` | `NULL` | `true` |
| `MOUNTED` | puntatore valido | `true` |

---

## Flusso dei dati

### Sequenza di montaggio

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant SPIDRV as spi_master
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_mount()
    alt già montato (card != NULL)
        STORE-->>MAIN: ESP_OK (no-op)
    else primo montaggio o rimontaggio dopo smontaggio
        alt bus SPI non ancora inizializzato
            STORE->>SPIDRV: spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)
            SPIDRV-->>STORE: ESP_OK / errore
            alt errore
                STORE-->>MAIN: restituisce errore (ESP_LOGE)
            end
            Note over STORE: spi_bus_inited = true
        end
        STORE->>FATDRV: esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, host, slot, mount_cfg, &card)
        FATDRV-->>STORE: ESP_OK / errore
        alt errore
            STORE-->>MAIN: restituisce errore (ESP_LOGW)
        else successo
            Note over STORE: card != NULL
            STORE-->>MAIN: ESP_OK
        end
    end
```

### Sequenza di smontaggio

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_unmount()
    alt card == NULL
        Note over STORE: no-op, ritorno silenzioso
    else la scheda è montata
        STORE->>FATDRV: esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)
        FATDRV-->>STORE: (void)
        Note over STORE: card = NULL\nspi_bus_inited resta true
        STORE-->>MAIN: (void)
    end
```

---

## Pattern di utilizzo nell'app di fabbrica

La scheda SD non viene mantenuta montata permanentemente. Ogni utilizzatore in `main.c` segue lo stesso pattern **montaggio → utilizzo → smontaggio**:

```mermaid
flowchart TD
    START([Azione utente o avvio])
    PROBE["probe_sd_files()"]
    FW_UPDATE["action_sd_update()"]
    RES_UPDATE["action_sd_update_res()"]

    MOUNT["sdcard_mount()"]
    CHECK{Montaggio OK?}
    USE["fopen / fread / fwrite\n(POSIX tramite VFS in SD_MOUNT_POINT)"]
    UNMOUNT["sdcard_unmount()"]
    ERR["Mostra lo stato di errore sul display\n(testo rosso)"]

    START --> PROBE & FW_UPDATE & RES_UPDATE
    PROBE & FW_UPDATE & RES_UPDATE --> MOUNT
    MOUNT --> CHECK
    CHECK -- No --> ERR
    CHECK -- Sì --> USE
    USE --> UNMOUNT
```

### Riepilogo dei chiamanti

| Chiamante in `main.c` | Quando viene invocato | Scopo della scheda SD |
|--------------------|--------------|-----------------|
| `probe_sd_files()` | All'avvio e dopo determinati percorsi di recupero da errori | Rileva la presenza di `esp3dfw.bin` / `ui_resources.bin` per abilitare o disabilitare (in grigio) le voci di menu; smonta immediatamente dopo la scansione |
| `action_sd_update()` | L'utente tocca Conferma (✓) su "SD → app0" o "SD → app1" | Legge `esp3dfw.bin` in blocchi da 1 KB tramite `fread`, scrive nella partizione OTA tramite `esp_ota_write`; rinomina il file in `.ok` / `.bad` al termine |
| `action_sd_update_res()` | L'utente tocca Conferma (✓) su "SD → resources" | Legge `ui_resources.bin`, convalida l'intestazione di build di 16 byte, scrive direttamente nella partizione dati `ui_resources` tramite `esp_partition_write` |

---

## Flusso del processo di operazione di flash

Questo diagramma mostra come il modulo di archiviazione partecipa al flusso completo di aggiornamento del firmware, dalla selezione di una voce del menu da parte dell'utente fino al riavvio:

```mermaid
flowchart TD
    A([L'utente seleziona l'aggiornamento del firmware da SD]) --> B["sdcard_mount()"]
    B --> C{Montaggio OK?}
    C -- No --> D["Mostra lo stato 'No SD card!'\n(sdcard_unmount non fa nulla)"]
    C -- Sì --> E["fopen(esp3dfw.bin)"]
    E --> F{File trovato?}
    F -- No --> G["Mostra 'No esp3dfw.bin!'\nfclose\nsdcard_unmount()"]
    F -- Sì --> I["Convalida la dimensione del file\nrispetto alla dimensione della partizione di destinazione"]
    I --> J{Dimensione valida?}
    J -- No --> K["Mostra 'Invalid size!'\nfclose\nsdcard_unmount()"]
    J -- Sì --> L["esp_ota_begin()"]
    L --> M["Ciclo: fread 1 KB chunk\n-> esp_ota_write\n-> draw_progress()"]
    M --> N{Tutti i byte scritti?}
    N -- errore --> O["esp_ota_abort()\nfclose\nsdcard_unmount()"]
    N -- Sì --> P["esp_ota_end()\nesp_ota_set_boot_partition()"]
    P --> Q["fclose\nRinomina in esp3dfw.ok\nsdcard_unmount()"]
    Q --> R["esp_restart()"]
```

---

## Registrazione dei log

| Macro | Visibilità | Usata per |
|-------|-----------|---------|
| `FACTORY_LOGD(TAG, ...)` | Solo quando `FACTORY_LOG_LEVEL != 0` | Avanzamento dettagliato: avvio del mount, percorso montato, guardia del già montato, non montato |
| `ESP_LOGE(TAG, ...)` | Sempre | Errori fatali: fallimento dell'inizializzazione del bus SPI |
| `ESP_LOGW(TAG, ...)` | Sempre | Avvisi non fatali: fallimento del mount FAT (scheda assente o non leggibile) |
| `sdmmc_card_print_info(stdout, card)` | Solo quando `FACTORY_LOG_LEVEL != 0` | Stampa la geometria della scheda (capacità, classe di velocità, larghezza del bus) in caso di mount riuscito |

### Silenziamento dello stack SD

All'avvio dell'applicazione, `factory_log_silence_sd_stack()` (in `factory_log.h`) imposta tutti i tag di log del sottosistema SD di ESP-IDF su `ESP_LOG_NONE`:

```
sdmmc, vfs_fat_sdmmc, sdmmc_periph, sdmmc_req,
sdmmc_common, fatfs, sdspi, sd_diskio
```

Questo impedisce che l'output di inizializzazione dettagliato dello stack SD di ESP-IDF intasi la console della factory app. Gli errori provenienti da `sdcard.c` stesso restano sempre visibili perché usano direttamente `ESP_LOGE` / `ESP_LOGW`: questi bypassano il filtro per tag applicato ai driver SDK.

---

## Decisioni di design

### Bus SPI mantenuto dopo lo smontaggio

Il bus SPI viene inizializzato una sola volta alla prima chiamata di `sdcard_mount()` e **non viene mai liberato**, nemmeno dopo `sdcard_unmount()`. Il commento inline nel sorgente riporta:

> *"Mantieni il bus SPI inizializzato: liberarlo può interferire con il SPI del TFT. Il bus verrà riutilizzato al montaggio successivo."*

**Nota specifica della scheda:** su HMI43V3 il display RM68120 usa un **bus parallelo i80** (non SPI), quindi non c'è alcun dispositivo TFT in contesa per `SD_SPI_HOST`. Il commento inline deriva dal template factory-app comune condiviso tra tutte le schede della raccolta BSP (su schede come `esp32s3_bzm_tft35_gt911` il display ST7796 condivide effettivamente la periferica SPI — vedi [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md)). Su questa scheda mantenere il bus resta comunque l'approccio corretto perché:

1. Evita il costo di `spi_bus_initialize()` a ogni ciclo di montaggio/smontaggio (chiamato più volte durante una singola sessione factory).
2. Mantiene uno schema di codice coerente e prevedibile su tutte le schede, senza branch `#ifdef` specifici della scheda in questo file di template condiviso.

### Nessun formato automatico

`format_if_mount_failed = false` garantisce che la factory app non distrugga mai accidentalmente il contenuto della scheda SD. La scheda è tipicamente quella di un tecnico, che può contenere binari del firmware per più varianti di scheda.

### Montaggio / smontaggio su richiesta

La scheda SD viene montata solo per la durata della singola operazione e subito smontata subito dopo. Questo:

- Mantiene il layer FAT inattivo durante il rendering intensivo del display (il ridisegno del menu factory è guidato dal DMA i80, non correlato alla SD).
- Evita di lasciare la scheda in uno stato incoerente se la scheda perde alimentazione a metà operazione.
- Permette al percorso VFS di riflettere in modo pulito la presenza della scheda: chi chiama riceve un errore di montaggio e sa che la scheda è assente, invece di scoprirlo a metà lettura.

### Protezione idempotente del montaggio

Il controllo `card != NULL` all'inizio di `sdcard_mount()` rende la funzione sicura da chiamare più volte senza inizializzare due volte il layer FAT. `probe_sd_files()` viene chiamata all'avvio e dopo alcuni percorsi di recupero da errori: chi chiama non deve tenere traccia dello stato del montaggio.

---

## Moduli correlati

| Modulo | Relazione |
|--------|-------------|
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | Unico chiamante — invoca `sdcard_mount()` / `sdcard_unmount()` ed esegue tutto l'I/O POSIX sui file tramite il VFS (`probe_sd_files`, `action_sd_update`, `action_sd_update_res`) |
| [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) | Usa il bus parallelo i80 (non SPI); nessuna dipendenza a runtime dal bus SPI di questo modulo |
| [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) | Nessuna dipendenza diretta; gli eventi touch in `main.c` innescano in modo indiretto le operazioni SD |
| [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) | Script di flash lato host usati per programmare inizialmente i binari risidenti sulla SD; nessuna dipendenza a runtime |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | Fornisce `hw_config.h` con le macro dei pin e della frequenza `SD_*` usate qui |
| [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) | Modulo genitore — contesto completo della factory app, incluso il layout delle partizioni, l'interazione con il bootloader, il design del display i80 e il flusso OTA |
| [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md) | Modulo analogo sulla pulsantiera PiBot (stesso schema SPI-FAT; quella scheda ha buzzer/encoder/pulsanti fisici) |
| [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | Il più vicino tra i simili — stesso template di implementazione; il display condivide il bus SPI, ed è per questo che il commento sul bus mantenuto fa riferimento al SPI del TFT |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | Modulo analogo sulla scheda con display RGB da 7" |
