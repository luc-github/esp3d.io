---
title: "pibot_pendant_v1_0_factory_app_storage"
---

# pibot\_pendant\_v1\_0\_factory\_app\_storage

Modulo di archiviazione sulla scheda SD per l'applicazione di fabbrica della pulsantiera PiBot v1.0. Fornisce l'interfaccia a due funzioni
(`sdcard_mount` / `sdcard_unmount`) che l'app di fabbrica usa per leggere il firmware e i binari delle risorse
da una scheda SD e trasferirli nelle partizioni di flash tramite il layer VFS FAT di ESP-IDF.

> **Contesto trasversale tra le schede:** ogni scheda supportata ha il proprio `sdcard.c` con la stessa
> API `sdcard_mount` / `sdcard_unmount`. Il comportamento generico e le motivazioni di progettazione condivisi da
> tutte le schede sono documentati in [factory\_sdcard.md](factory_sdcard.md). Questo documento tratta i
> dettagli specifici della pulsantiera PiBot v1.0: il cablaggio esatto dell'hardware, le assegnazioni dei pin, la topologia a due bus
> e il modo in cui il modulo si inserisce nell'albero dei sotto-moduli dell'app di fabbrica di PiBot.

---

## Indice

1. [Scopo del modulo](#1-scopo-del-modulo)
2. [Posizione nell'app di fabbrica](#2-posizione-nellapp-di-fabbrica)
3. [Architettura e componenti](#3-architettura-e-componenti)
4. [API pubblica](#4-api-pubblica)
5. [Configurazione hardware](#5-configurazione-hardware)
6. [Ciclo di vita del bus SPI](#6-ciclo-di-vita-del-bus-spi)
7. [Macchina a stati di mount / unmount](#7-macchina-a-stati-di-mount--unmount)
8. [Flusso dei dati — operazioni SD nell'app di fabbrica](#8-flusso-dei-dati--operazioni-sd-nella-factory-app)
9. [Controllo del logging](#9-controllo-dei-log)
10. [Scelte di progettazione e vincoli](#10-decisioni-di-design-e-vincoli)
11. [Elenco dei file](#11-inventario-dei-file)

---

## 1. Scopo del modulo

L'applicazione di fabbrica per la pulsantiera PiBot v1.0 è un'app ESP-IDF autonoma e minimale,
archiviata in una partizione `factory` dedicata. Il suo compito principale è consentire il flash sul campo del firmware
principale della pulsantiera e del binario delle risorse dell'interfaccia senza richiedere un cavo USB o un server OTA: l'
operatore copia un file binario su una scheda SD e seleziona la relativa azione di aggiornamento dal
menu dell'app di fabbrica.

Questo modulo di archiviazione gestisce l'intero layer della scheda SD:

- Inizializzare il bus SPI una sola volta per ogni accensione.
- Montare e smontare il filesystem FAT su richiesta.
- Esporre una coppia `mount` / `unmount` pulita, così che il resto dell'app di fabbrica possa aprire i file
  tramite chiamate POSIX standard senza sapere nulla della configurazione SPI o VFS.

Il modulo mantiene deliberatamente un ambito ristretto. **Non** legge né scrive file: tale
responsabilità appartiene a chi lo chiama in `main.c` (`action_sd_update`, `action_sd_update_res`,
`probe_sd_files`), che usano chiamate standard `fopen` / `fread` / `fclose` sul punto di mount VFS
`/sdcard`.

---

## 2. Posizione nell'app di fabbrica

L'applicazione di fabbrica è suddivisa in cinque sotto-moduli specializzati. Questo modulo di archiviazione è l'unico
che interagisce con l'hardware della scheda SD.

```mermaid
graph TD
    FACTORY["pibot_pendant_v1_0_factory_app"]

    MAIN["pibot_pendant_v1_0_factory_app_main<br/>(main.c - menu, logica del flash OTA)"]
    DISPLAY["pibot_pendant_v1_0_factory_app_display<br/>(gfx.c + ili9341.c - framebuffer grezzo)"]
    INPUT["pibot_pendant_v1_0_factory_app_input<br/>(pulsanti, encoder, touch, buzzer)"]
    STORAGE["⬛ pibot_pendant_v1_0_factory_app_storage<br/>(sdcard.c - questo modulo)"]
    TOOLS["pibot_pendant_v1_0_factory_app_tools<br/>(script di flash e font lato host)"]

    FACTORY --> MAIN
    FACTORY --> DISPLAY
    FACTORY --> INPUT
    FACTORY --> STORAGE
    FACTORY --> TOOLS

    MAIN -->|sdcard_mount / sdcard_unmount| STORAGE
    MAIN -->|chiamate di disegno gfx_*| DISPLAY
    MAIN -->|letture di pulsanti / encoder / touch| INPUT
```

Il bootloader che decide se avviare l'app di fabbrica o il firmware principale è documentato
in [pibot\_pendant\_v1\_0\_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 3. Architettura e componenti

### 3.1 Diagramma di dipendenza dei componenti

```mermaid
graph LR
    subgraph "Modulo di archiviazione dell'app di fabbrica"
        sdcard_c["sdcard.c"]
    end

    subgraph "Framework ESP-IDF"
        VFS["esp_vfs_fat<br/>FAT su VFS"]
        SDSPI["sdspi_host<br/>ponte SPI ↔ SDMMC"]
        SPIDRV["spi_common<br/>driver del bus SPI"]
        SDMMC["sdmmc_cmd<br/>helper per le informazioni della scheda"]
    end

    subgraph "Supporto scheda"
        HWCFG["hw_config.h<br/>costanti pin + frequenza"]
        FACTLOG["factory_log.h<br/>macro FACTORY_LOGD<br/>+ helper di silenziamento"]
    end

    sdcard_c --> VFS
    sdcard_c --> SDSPI
    sdcard_c --> SPIDRV
    sdcard_c --> SDMMC
    sdcard_c --> HWCFG
    sdcard_c --> FACTLOG
```

### 3.2 Simboli interni al modulo

| Simbolo | Tipo | Visibilità | Scopo |
|---|---|---|---|
| `card` | `static sdmmc_card_t *` | privato del file | Punta al descrittore della scheda montata; `NULL` se non montata |
| `spi_bus_inited` | `static bool` | privato del file | Controlla l'inizializzazione una sola volta del bus SPI |
| `sdcard_mount()` | funzione | **pubblico** | Inizializza il bus SPI (una volta) e monta il volume FAT |
| `sdcard_unmount()` | funzione | **pubblico** | Smonta il volume FAT; mantiene attivo il bus SPI |

---

## 4. API pubblica

Dichiarata in `boards/pibot_pendant_v1_0/Factory/main/sdcard.h`.

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

**Sequenza di operazioni:**

1. Restituisce `ESP_OK` immediatamente se `card != NULL` — chi la chiama può chiamarla in modo
   speculativo senza pagare il costo di un nuovo mount.
2. Se `spi_bus_inited == false`, chiama `spi_bus_initialize(SD_SPI_HOST, …)` con la configurazione
   dei pin presente in `hw_config.h` e `max_transfer_sz = 4096`. Imposta `spi_bus_inited = true`
   in caso di successo.
3. Costruisce `sdspi_device_config_t` con `gpio_cs = SD_CS` e `host_id = SD_SPI_HOST`.
4. Costruisce `sdmmc_host_t` con `slot = SD_SPI_HOST` e `max_freq_khz = SD_FREQ_KHZ`.
5. Chiama `esp_vfs_fat_sdspi_mount()` con una configurazione di mount che:
   - imposta `format_if_mount_failed = false` — lo strumento di fabbrica non deve mai cancellare
     silenziosamente i dati dell'utente
   - limita i file aperti a `max_files = 4`
   - abilita `disk_status_check_enable = true` per rilevare la rimozione della scheda tra
     un'operazione e l'altra
6. In caso di successo, memorizza il puntatore della scheda in `card` e, se `FACTORY_LOG_LEVEL`
   è diverso da zero, stampa le informazioni sulla scheda tramite `sdmmc_card_print_info`.

**Valori di ritorno:**

| Valore | Significato |
|---|---|
| `ESP_OK` | Scheda montata (o già montata) |
| `ESP_ERR_*` da `spi_bus_initialize` | Inizializzazione del bus SPI non riuscita |
| `ESP_ERR_*` da `esp_vfs_fat_sdspi_mount` | Nessuna scheda inserita, scheda non valida o errore VFS |

Chi la chiama mostra uno stato di errore a ogni ritorno diverso da `ESP_OK` e non prosegue con
l'I/O dei file.
Il modulo non esegue tentativi interni.

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

Se `card != NULL`, chiama `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` e imposta
`card = NULL`. Il bus SPI (`SD_SPI_HOST`) **non** viene liberato durante lo smontaggio.
Vedi [§6](#6-ciclo-di-vita-del-bus-spi) per la motivazione.

---

## 5. Configurazione hardware

Tutte le costanti sono definite in `boards/pibot_pendant_v1_0/Factory/main/hw_config.h`.

### Bus SPI della scheda SD (`SPI3_HOST` / VSPI)

| Costante | Valore | Ruolo |
|---|---|---|
| `SD_SPI_HOST` | `SPI3_HOST` | Periferico VSPI dell'ESP32 |
| `SD_MOSI` | `GPIO_NUM_23` | SPI MOSI |
| `SD_MISO` | `GPIO_NUM_19` | SPI MISO |
| `SD_CLK` | `GPIO_NUM_18` | Clock SPI |
| `SD_CS` | `GPIO_NUM_5` | Chip-select SD (attivo basso) |
| `SD_FREQ_KHZ` | `20000` | Clock massimo di 20 MHz |
| `SD_MOUNT_POINT` | `"/sdcard"` | Prefisso del percorso VFS per tutte le operazioni di I/O sui file |

### Bus SPI del display TFT (`SPI2_HOST` / HSPI) — per riferimento

| Costante | Valore |
|---|---|
| `TFT_HOST` | `SPI2_HOST` |
| `TFT_MOSI` | `GPIO_NUM_13` |
| `TFT_CLK` | `GPIO_NUM_14` |
| `TFT_MISO` | `GPIO_NUM_12` |
| `TFT_CS` | `GPIO_NUM_15` |

Il PiBot Pendant v1.0 collega la scheda SD e il TFT a **periferici SPI diversi dell'ESP32**
(`SPI3_HOST` rispetto a `SPI2_HOST`) su **pin GPIO diversi**: sono elettricamente indipendenti.
Questo distingue il PiBot dalle schede in cui entrambi i dispositivi condividono un unico host SPI. Vedi
[§6](#6-ciclo-di-vita-del-bus-spi) per capire perché `SPI3_HOST` viene mantenuto attivo anche dopo lo smontaggio.

---

## 6. Ciclo di vita del bus SPI

```mermaid
sequenceDiagram
    participant APP as App di fabbrica (main.c)
    participant STORE as sdcard.c
    participant SPI3 as SPI3_HOST - SD (VSPI)
    participant SPI2 as SPI2_HOST - TFT (HSPI)

    Note over SPI2: Inizializzato da ili9341_init() all'avvio - completamente indipendente

    APP->>STORE: sdcard_mount()
    STORE->>SPI3: spi_bus_initialize() [solo prima chiamata]
    Note right of SPI3: spi_bus_inited = true
    STORE->>SPI3: esp_vfs_fat_sdspi_mount()
    SPI3-->>STORE: handle della scheda
    STORE-->>APP: ESP_OK

    APP->>APP: fopen / fread / fclose tramite VFS

    APP->>STORE: sdcard_unmount()
    STORE->>SPI3: esp_vfs_fat_sdcard_unmount()
    Note right of SPI3: Livello host VFS + SDMMC rimosso<br/>Il driver del bus SPI3 resta attivo<br/>spi_bus_inited resta true

    APP->>STORE: sdcard_mount() [seconda chiamata, ad es. dopo probe_sd_files]
    STORE->>SPI3: esp_vfs_fat_sdspi_mount() [salta spi_bus_initialize]
    SPI3-->>STORE: Gestione scheda
    STORE-->>APP: ESP_OK
```

**Perché il bus SPI non viene mai liberato:**

Sebbene `SPI3_HOST` e `SPI2_HOST` siano periferiche separate su questa scheda, chiamare
`spi_bus_free()` e poi `spi_bus_initialize()` a ogni ciclo di mount/unmount aggiunge un overhead
non necessario e rischia di compromettere la gestione interna dei canali DMA di ESP-IDF.
Mantenere `SPI3_HOST` attivo significa che le chiamate successive a `sdcard_mount` saltano
l'inizializzazione del bus e passano direttamente a `esp_vfs_fat_sdspi_mount`, il che è più
veloce ed evita qualsiasi rischio di corruzione dello stato interno dell'IDF. Il flag
`spi_bus_inited` garantisce che `spi_bus_initialize` venga chiamato al massimo una volta per ogni
accensione, indipendentemente dal numero di cicli di mount/unmount che avvengono.

Lo stesso pattern di codice viene eseguito su schede in cui TFT e SD **condividono davvero** un
singolo host SPI: su quelle schede, liberare il bus romperebbe immediatamente il display. La
disposizione a due bus del PiBot rende il vincolo meno severo, ma il design conservativo viene
mantenuto per portabilità e sicurezza.

---

## 7. Macchina a stati di mount / unmount

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : accensione\nspi_bus_inited = false\ncard = NULL

    Uninitialized --> BusReady : sdcard_mount()\nspi_bus_initialize() OK\nspi_bus_inited = true

    Uninitialized --> Uninitialized : sdcard_mount()\nspi_bus_initialize() FALLISCE\n(stato invariato)

    BusReady --> Mounted : sdcard_mount()\nesp_vfs_fat_sdspi_mount() OK\ncard != NULL

    BusReady --> BusReady : sdcard_mount()\nmount FALLISCE (nessuna scheda / scheda difettosa)\ncard resta NULL

    Mounted --> Mounted : sdcard_mount() chiamata di nuovo\ncard != NULL → restituisce ESP_OK\n(no-op)

    Mounted --> BusReady : sdcard_unmount()\nesp_vfs_fat_sdcard_unmount()\ncard = NULL\nil bus SPI3 resta attivo

    BusReady --> Mounted : sdcard_mount()\nesp_vfs_fat_sdspi_mount() OK\n(omette spi_bus_initialize)
```

**Invariante principale:** `spi_bus_inited` non viene mai reimpostato a `false`. Una volta che il
bus SPI è attivo, resta attivo per l'intera durata della sessione della factory-app.

---

## 8. Flusso dei dati — operazioni SD nella factory-app

Tre funzioni in `main.c` usano questo modulo. Tutte seguono lo stesso pattern di acquisizione →
utilizzo → rilascio, con `sdcard_mount` e `sdcard_unmount` che racchiudono ogni sessione di I/O sui
file.

```mermaid
sequenceDiagram
    participant MENU as menu di main.c
    participant STORE as sdcard.c
    participant VFS as VFS / FAT (/sdcard)
    participant FLASH as esp_partition / esp_ota

    rect rgb(230, 245, 255)
        Note over MENU,VFS: probe_sd_files() - chiamata all'avvio e dopo aggiornamenti falliti
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK
        MENU->>VFS: fopen("/sdcard/esp3dfw.bin")
        VFS-->>MENU: FILE* o NULL → imposta sd_has_fw
        MENU->>VFS: fopen("/sdcard/ui_resources.bin")
        VFS-->>MENU: FILE* o NULL → imposta sd_has_res
        MENU->>STORE: sdcard_unmount()
    end

    rect rgb(230, 255, 230)
        Note over MENU,FLASH: action_sd_update() - azione del menu 'Flash del firmware'
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK (bus già attivo)
        MENU->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
        MENU->>FLASH: esp_ota_begin(update_part, fw_size)
        loop chunk da 1 KiB fino a EOF
            MENU->>VFS: fread(buf, 1, 1024, file)
            MENU->>FLASH: esp_ota_write(ota_handle, buf, len)
            MENU->>MENU: draw_progress(percent)
        end
        MENU->>VFS: fclose(file)
        MENU->>FLASH: esp_ota_end() → esp_ota_set_boot_partition()
        MENU->>VFS: rinomina esp3dfw.bin → esp3dfw.ok  [in caso di successo]
        MENU->>STORE: sdcard_unmount()
        MENU->>MENU: esp_restart()
    end

    rect rgb(255, 245, 220)
        Note over MENU,FLASH: action_sd_update_res() - azione del menu 'Flash risorse UI'
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK
        MENU->>VFS: fopen("/sdcard/ui_resources.bin", "rb")
        MENU->>FLASH: esp_partition_erase_range(ui_resources, 0, size)
        loop Blocchi da 1 KiB fino a EOF
            MENU->>VFS: fread(buf, 1, 1024, file)
            MENU->>FLASH: esp_partition_write(ui_resources, offset, buf, len)
            MENU->>MENU: draw_progress(percent)
        end
        MENU->>VFS: fclose(file)
        MENU->>VFS: rinomina ui_resources.bin → ui_resources.ok  [in caso di successo]
        MENU->>STORE: sdcard_unmount()
        MENU->>MENU: esp_restart()
    end
```

### Convenzioni dei file sulla scheda SD

I file devono essere posizionati nella radice del filesystem FAT della scheda SD:

| Nome file | Scopo | Rinominato in caso di successo | Rinominato in caso di errore |
|---|---|---|---|
| `esp3dfw.bin` | Firmware principale della pulsantiera (binario OTA) | `esp3dfw.ok` | `esp3dfw.bad` |
| `ui_resources.bin` | Immagine della partizione di risorse con icone / font dell'interfaccia | `ui_resources.ok` | `ui_resources.bad` |

Rinominare il file sorgente dopo ciascuna operazione evita un flash accidentale del firmware al boot
successivo e lascia comunque un artefatto diagnostico sulla scheda. L'estensione `.ok` / `.bad`
consente a un operatore di distinguere un'esecuzione precedente riuscita da una fallita senza
avere bisogno di un monitor UART.

> Per il formato binario di `ui_resources.bin` e per sapere come generarlo, vedi la guida
> [`ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## 9. Controllo dei log

### Macro `FACTORY_LOGD`

`sdcard.c` emette messaggi di trace tramite `FACTORY_LOGD(TAG, ...)` con il tag `"SDCARD"`. La macro
si espande in `ESP_LOGI` quando `FACTORY_LOG_LEVEL` è diverso da zero, e in un no-op a costo zero
nelle build di produzione:

```c
/* factory_log.h */
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)   /* compiled out */
#endif
```

`FACTORY_LOG_LEVEL` viene impostato a tempo di compilazione da `ENABLE_FACTORY_DEBUG_LOG` in
`Factory/CMakeLists.txt`. Gli errori critici (`ESP_LOGE`) e gli avvisi (`ESP_LOGW`) in `sdcard.c`
**non** sono subordinati a questa macro: restano attivi in tutte le build. L'output delle
informazioni sulla scheda (`sdmmc_card_print_info`) è inoltre protetto da `#if FACTORY_LOG_LEVEL`.

### `factory_log_silence_sd_stack()`

Lo stack di driver SD/FAT di ESP-IDF è molto verboso al livello `INFO`. Nelle build di debug
(`FACTORY_LOG_LEVEL = 1`), il limite massimo dei log in sdkconfig viene portato a `INFO` per tutti
i tag, il che fa comparire il rumore del sottosistema SD anche se non aggiunge alcun valore per il
debug della logica della factory app stessa. `factory_log_silence_sd_stack()` applica a runtime
degli override dinamici dei livelli per sopprimere otto tag specifici dei driver interni:

| Tag silenziato | Livello |
|---|---|
| `sdmmc` | Livello del protocollo SDMMC |
| `vfs_fat_sdmmc` | Ponte VFS FAT ↔ SDMMC |
| `sdmmc_periph` | Inizializzazione della periferica SPI |
| `sdmmc_req` | Gestore delle richieste SDMMC |
| `sdmmc_common` | Funzioni di supporto SDMMC condivise |
| `fatfs` | Libreria FatFs |
| `sdspi` | Driver host SPI ↔ SDMMC |
| `sd_diskio` | Livello di I/O del disco |

Questa funzione viene chiamata da `main.c` prima della prima invocazione di `sdcard_mount()`. Non
ha alcun effetto sul tag `"SDCARD"` usato da `sdcard.c` stesso.

> I log interni di IDF emessi prima di `app_main()` (inizializzazione della flash SPI, tabella delle
> partizioni, banner di avvio) non possono essere subordinati a runtime. Vengono silenziati
> separatamente da `sdkconfig.prod_log`, applicato da `cmake/targets.cmake` quando
> `ENABLE_FACTORY_DEBUG_LOG` è OFF.

---

## 10. Decisioni di design e vincoli

| Decisione | Motivazione |
|---|---|
| `format_if_mount_failed = false` | Uno strumento di factory non deve mai cancellare silenziosamente i dati dell'utente. Il fallimento del mount emerge come un errore visibile a schermo; la scheda SD non viene mai formattata di nuovo. |
| `max_files = 4` | La factory app apre al massimo due file alla volta. Un limite ridotto riduce la tabella interna dei descrittori di file del layer FAT, risparmiando RAM su un dispositivo con memoria limitata. |
| `disk_status_check_enable = true` | Rileva la rimozione della scheda tra una chiamata a `probe_sd_files` e una successiva chiamata a `action_sd_update`, così che il mount fallisca correttamente invece di operare su uno stato obsoleto. |
| `max_transfer_sz = 4096` | Corrisponde al buffer di lettura di 1 KiB nel ciclo di flash e lascia margine al motore DMA. `SPI_DMA_CH_AUTO` seleziona il canale automaticamente. |
| `SD_FREQ_KHZ = 20000` (20 MHz) | Clock conservativo, ben all'interno dell'intervallo affidabile per le schede SD tipiche. Velocità più elevate non sono necessarie per un flash del firmware una tantum. |
| Bus SPI mai liberato | Evita l'overhead di `spi_bus_free` / `spi_bus_initialize` in ogni ciclo di mount/unmount ed elimina qualsiasi rischio di interferenza con lo stato DMA interno di IDF. Lo schema è sicuro anche sulle schede che condividono un host SPI tra TFT e SD. Vedi [§6](#6-ciclo-di-vita-del-bus-spi). |
| Protezione del mount rientrante (`card != NULL`) | Chi chiama può invocare `sdcard_mount` senza dover tenere traccia se la scheda è già montata: utile quando `probe_sd_files` e `action_sd_update*` vengono eseguiti di seguito. |
| Protezione per l'inizializzazione SPI one-shot (`spi_bus_inited`) | `spi_bus_initialize` non è idempotente: chiamarla due volte sullo stesso host restituisce un errore. Il flag booleano garantisce che venga chiamata esattamente una volta per ogni accensione. |

---

## 11. Inventario dei file

| File | Ruolo |
|---|---|
| `boards/pibot_pendant_v1_0/Factory/main/sdcard.c` | Implementazione del modulo — `sdcard_mount` / `sdcard_unmount` |
| `boards/pibot_pendant_v1_0/Factory/main/sdcard.h` | Header pubblico — dichiara `sdcard_mount` / `sdcard_unmount` |
| `boards/pibot_pendant_v1_0/Factory/main/hw_config.h` | Costanti di pin e frequenza a livello di scheda (gruppo `SD_*`, gruppo `TFT_*`) |
| `boards/pibot_pendant_v1_0/Factory/main/factory_log.h` | Macro `FACTORY_LOGD` + `factory_log_silence_sd_stack()` |

### Documentazione correlata

| Documento | Relazione |
|---|---|
| [factory\_sdcard.md](factory_sdcard.md) | Riferimento trasversale alle schede per lo stesso schema `sdcard_mount` / `sdcard_unmount`: copre tutte le schede supportate, la motivazione di design generica e il contratto dei simboli di `hw_config.h` |
| [pibot\_pendant\_v1\_0\_factory\_app\_main.md](pibot_pendant_v1_0_factory_app_main.md) | Unico chiamante di `sdcard_mount` / `sdcard_unmount`; implementa `probe_sd_files`, `action_sd_update`, `action_sd_update_res` |
| [pibot\_pendant\_v1\_0\_factory\_app\_display.md](pibot_pendant_v1_0_factory_app_display.md) | Driver del display ILI9341 che possiede `SPI2_HOST`; contesto per la topologia a due bus descritta in §5 e §6 |
| [pibot\_pendant\_v1\_0\_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Bootloader personalizzato che avvia la factory app alla pressione di un pulsante; documenta la sequenza di backup/ripristino di otadata |
| [pibot\_pendant\_v1\_0\_factory\_app\_tools.md](pibot_pendant_v1_0_factory_app_tools.md) | Strumenti Python lato host (`flash_all.py`, `flash_factory.py`) per il flash iniziale in produzione senza una scheda SD |
