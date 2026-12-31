---
title: "esp32s3_8048s070c_factory_app_storage"
---

# esp32s3_8048s070c_factory_app_storage

## Introduzione

Il modulo `esp32s3_8048s070c_factory_app_storage` è il livello di archiviazione su scheda SD per l'applicazione di recupero Factory sulla scheda **ESP32-S3 8048S070C** (pannello capacitivo touch da 7,0", 800×480). Imbacchula il VFS FAT di ESP-IDF su SDSPI in un'API minima a due funzioni — `sdcard_mount` / `sdcard_unmount` — che la logica principale dell'applicazione factory chiama ogni volta che deve leggere un binario del firmware o un'immagine delle risorse dell'interfaccia da una scheda SD.

Questo modulo ha intenzionalmente un ambito ristretto. Si occupa soltanto della configurazione del bus SPI, del ciclo di vita dell'handle della scheda e della registrazione nel VFS. Le operazioni di I/O sui file, il flash OTA e la segnalazione dell'avanzamento sono gestite esclusivamente dal modulo genitore [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md).

---

## Posizione del modulo nell'applicazione Factory

L'applicazione factory è strutturata come cinque sotto-moduli fratelli sotto il genitore `esp32s3_8048s070c_factory_app`. Il modulo di archiviazione è l'unico che si occupa della memoria di massa persistente:

```mermaid
graph TD
    FAP["esp32s3_8048s070c_factory_app"]

    FAP --> MAIN["esp32s3_8048s070c_factory_app_main<br/>(main.c - orchestrazione, OTA, menu)"]
    FAP --> DISP["esp32s3_8048s070c_factory_app_display<br/>(gfx.c - framebuffer, primitive di disegno)"]
    FAP --> INPUT["esp32s3_8048s070c_factory_app_input<br/>(pulsanti, encoder, touch, buzzer)"]
    FAP --> STORE["esp32s3_8048s070c_factory_app_storage<br/>(sdcard.c - montaggio/smontaggio SD SPI) ◀ modulo corrente"]
    FAP --> TOOLS["esp32s3_8048s070c_factory_app_tools<br/>(flash_all.py, flash_factory.py, …)"]

    style STORE fill:#2d5a27,color:#fff,stroke:#5a9e50
```

Il layer BSP utilizzato dal firmware **main** (task LVGL, touch, flush del display) risiede nel modulo fratello [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md); quel codice **non** è attivo durante l'esecuzione dell'app factory.

---

## File sorgente

| File | Ruolo |
|---|---|
| `boards/esp32s3_8048s070c/Factory/main/sdcard.c` | Implementazione — init del bus SPI, mount FAT VFS, ciclo di vita dell'handle della scheda |
| `boards/esp32s3_8048s070c/Factory/main/sdcard.h` | Header pubblico — dichiara `sdcard_mount()` e `sdcard_unmount()` |
| `boards/esp32s3_8048s070c/Factory/main/hw_config.h` | Costanti dei pin e del bus utilizzate da `sdcard.c` |
| `boards/esp32s3_8048s070c/Factory/main/factory_log.h` | Macro `FACTORY_LOGD` + `factory_log_silence_sd_stack()` |

---

## Configurazione hardware

Tutte le costanti relative alla SD sono definite in `hw_config.h` e utilizzate a tempo di compilazione da `sdcard.c`. Non avviene alcuna selezione dei pin a runtime.

### Assegnazione dei pin SPI

| Segnale | GPIO | Direzione |
|---|---|---|
| `SD_MOSI` | GPIO 11 | Host → Scheda |
| `SD_MISO` | GPIO 13 | Scheda → Host |
| `SD_CLK`  | GPIO 12 | Clock |
| `SD_CS`   | GPIO 10 | Chip Select (attivo basso) |

### Costanti del bus e del mount

| Costante | Valore | Descrizione |
|---|---|---|
| `SD_SPI_HOST` | `SPI2_HOST` | Identificatore della periferica SPI ESP-IDF |
| `SD_FREQ_KHZ` | `20000` (20 MHz) | Clock SPI massimo per i trasferimenti SD |
| `SD_MOUNT_POINT` | `"/sdcard"` | Percorso di mount VFS per l'accesso ai file POSIX |

> **Nota sulla condivisione del bus SPI:** il bus SPI (`SPI2_HOST`) è dedicato esclusivamente alla scheda SD all'interno dell'app factory. Il pannello da 7 pollici utilizza un'**interfaccia RGB parallela a 16 bit** (driver EK9716), non SPI — quindi non c'è alcun conflitto di bus tra display e scheda SD su questa scheda. Vedi [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) per la configurazione del bus parallelo EK9716.

---

## Architettura: livelli e dipendenze

```mermaid
graph TD
    MAIN["App principale Factory\n(main.c)"]

    subgraph StorageModule["esp32s3_8048s070c_factory_app_storage"]
        SDAPI["sdcard_mount() / sdcard_unmount()"]
        STATE["Stato statico\ncard: sdmmc_card_t*\nspi_bus_inited: bool"]
    end

    subgraph ESPIDF["Driver ESP-IDF"]
        SDSPI["driver/sdspi_host\n(protocollo SPI↔SD)"]
        SPIDRV["driver/spi_common\n(bus SPI2_HOST)"]
        VFS["esp_vfs_fat\n(FAT su SD → VFS POSIX)"]
        SDMMC["sdmmc_cmd\n(informazioni scheda / sdmmc_card_t)"]
    end

    HW["Hardware scheda SD\nGPIO 10/11/12/13"]
    HWCFG["hw_config.h\nCostanti pin + frequenza"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| SDAPI
    SDAPI --> STATE
    SDAPI --> SDSPI
    SDAPI --> SPIDRV
    SDAPI --> VFS
    SDAPI --> SDMMC
    SPIDRV --> HW
    HWCFG -.->|"costanti a tempo di compilazione"| SDAPI
```

---

## Riferimento API

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

Monta la scheda SD al percorso VFS `/sdcard` tramite SPI.

**Comportamento:**
- Se la scheda è già montata (`card != NULL`), restituisce immediatamente `ESP_OK` — è un'operazione idempotente, sicura da chiamare più volte.
- Se il bus SPI (`SPI2_HOST`) non è ancora stato inizializzato per questa sessione, chiama `spi_bus_initialize()` con le costanti dei pin di `hw_config.h` e imposta il flag interno `spi_bus_inited`.
- Configura lo slot del dispositivo SDSPI con `SD_CS` e `SD_SPI_HOST`.
- Configura l'host con `SD_FREQ_KHZ` (20 MHz max).
- Monta tramite `esp_vfs_fat_sdspi_mount()` con:
  - `format_if_mount_failed = false` — l'app di fabbrica non formatta mai una scheda SD.
  - `max_files = 4` — limite conservativo; durante le operazioni di flash è sempre aperto un solo file alla volta.
  - `disk_status_check_enable = true` — abilita il rilevamento della presenza della scheda.
- In caso di successo, registra le informazioni sulla scheda (solo quando `FACTORY_LOG_LEVEL` è impostato).

**Restituisce:** `ESP_OK` in caso di successo, oppure il codice `esp_err_t` della chiamata ESP-IDF che ha restituito un errore.

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

Smonta la scheda SD dal VFS.

**Comportamento:**
- Chiama `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` e imposta l'handle `card` a `NULL`.
- **NON de-inizializza il bus SPI.** L'handle del bus viene mantenuto intenzionalmente in vita attraverso i cicli di montaggio/smontaggio per prevenire interferenze con altre periferiche SPI. Vedi [Decisioni di design](#scelte-di-progettazione) di seguito.

---

## Stato interno

Il modulo utilizza due variabili con visibilità limitata al file (statiche):

| Variabile | Tipo | Valore iniziale | Descrizione |
|---|---|---|---|
| `card` | `sdmmc_card_t *` | `NULL` | Handle della scheda SD montata. `NULL` = non montata. |
| `spi_bus_inited` | `bool` | `false` | Traccia se `spi_bus_initialize()` è stata chiamata. Impedisce la ri-inizializzazione nelle chiamate di montaggio successive. |

---

## Flusso dei dati: sequenza di montaggio e operazioni sui file

Questo diagramma mostra il flusso completo da un'azione del menu dell'app di fabbrica, attraverso questo modulo, fino all'hardware della scheda SD e di nuovo al percorso di scrittura OTA:

```mermaid
sequenceDiagram
    participant MAIN as main.c<br/>(App principale di fabbrica)
    participant SD as sdcard.c<br/>(questo modulo)
    participant SPIDRV as Driver SPI<br/>(SPI2_HOST)
    participant VFS as ESP-IDF VFS FAT
    participant CARD as Hardware scheda SD

    Note over MAIN: L'utente seleziona 'SD → app0'

    MAIN->>SD: sdcard_mount()
    alt scheda già montata
        SD-->>MAIN: ESP_OK (ritorno immediato)
    else primo montaggio
        SD->>SPIDRV: spi_bus_initialize(SPI2_HOST, bus_cfg)
        SPIDRV-->>SD: ESP_OK
        SD->>VFS: esp_vfs_fat_sdspi_mount("/sdcard", ...)
        VFS->>CARD: Inizializzazione SPI + sequenza CMD0/CMD8/ACMD41
        CARD-->>VFS: Scheda pronta
        VFS-->>SD: ESP_OK + sdmmc_card_t*
        SD-->>MAIN: ESP_OK
    end

    MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
    VFS-->>MAIN: FILE*

    loop Lettura di blocchi da 1 KB
        MAIN->>VFS: fread(buf, 1, 1024, fw_file)
        VFS->>CARD: Lettura SPI
        CARD-->>VFS: dati
        VFS-->>MAIN: byte letti
        MAIN->>MAIN: esp_ota_write(ota_handle, buf, len)
        MAIN->>MAIN: draw_progress(percent)
    end

    MAIN->>VFS: fclose(fw_file)
    MAIN->>SD: sdcard_unmount()
    SD->>VFS: esp_vfs_fat_sdcard_unmount("/sdcard", card)
    VFS-->>SD: completato
    SD->>SD: card = NULL
    Note over SD: Bus SPI mantenuto attivo (spi_bus_inited=true)
    SD-->>MAIN: (void)
```

---

## Macchina a stati

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : Accensione / reset

    Uninitialized --> BusReady : spi_bus_initialize() OK\n(spi_bus_inited = true)
    Uninitialized --> Uninitialized : spi_bus_initialize() FAIL\n(restituisce un errore al chiamante)

    BusReady --> Mounted : esp_vfs_fat_sdspi_mount() OK\n(card != NULL)
    BusReady --> BusReady : mount FAIL\n(la scheda resta NULL, restituisce un errore)

    Mounted --> Mounted : sdcard_mount() chiamata di nuovo\n(idempotente, restituisce ESP_OK)
    Mounted --> BusReady : sdcard_unmount()\n(scheda = NULL, il bus resta attivo)

    note right of BusReady
        Bus SPI inizializzato ma
        nessuna scheda registrata nella VFS.
        Il nuovo mount salta l'inizializzazione del bus.
    end note

    note right of Mounted
        /sdcard accessibile tramite
        chiamate POSIX standard
        (fopen, fread, rename, remove).
    end note
```

---

## Integrazione: come il main dell'app factory usa questo modulo

Il main dell'app factory (`main.c`) chiama questo modulo in tre contesti distinti:

### 1. Probe di avvio (`probe_sd_files`)

Chiamata una volta all'avvio per rilevare quali file di aggiornamento sono presenti sulla scheda SD. Il risultato determina la colorazione delle voci di menu (verde = firmware disponibile, ciano = risorse disponibili):

```
app_main()
  └─ probe_sd_files()
       ├─ sdcard_mount()          ← storage module
       ├─ fopen(FW_FILENAME)      → sd_has_fw  = true/false
       ├─ fopen(RES_FILENAME)     → sd_has_res = true/false
       └─ sdcard_unmount()        ← storage module
```

### 2. Flash del firmware (`action_sd_update`)

Monta la scheda, apre `esp3dfw.bin`, la trasmette in blocchi da 1 KB tramite `esp_ota_write`, poi la smonta. In caso di successo il file sorgente viene rinominato in `esp3dfw.ok`; in caso di errore in `esp3dfw.bad`:

```
action_sd_update(target_label)
  ├─ sdcard_mount()               ← storage module
  ├─ fopen("/sdcard/esp3dfw.bin")
  ├─ [OTA write loop with progress]
  ├─ fclose()
  ├─ rename(FW_FILENAME → FW_OK_FILENAME or FW_BAD_FILENAME)
  └─ sdcard_unmount()             ← storage module
```

### 3. Flash delle risorse UI (`action_sd_update_res`)

Monta la scheda, convalida l'intestazione di build di `ui_resources.bin` (magic `"ESP3"` di 4 byte + tag di variante di 12 caratteri), cancella la partizione flash `ui_resources` e scrive l'immagine direttamente. Il file viene rinominato in `ui_resources.ok` o `ui_resources.bad` al termine:

```
action_sd_update_res()
  ├─ sdcard_mount()               ← storage module
  ├─ fopen("/sdcard/ui_resources.bin")
  ├─ fread(16-byte header) → variant validation
  ├─ esp_partition_erase_range(ui_resources)
  ├─ [partition write loop with progress]
  ├─ fclose()
  ├─ rename(RES_FILENAME → RES_OK_FILENAME or RES_BAD_FILENAME)
  └─ sdcard_unmount()             ← storage module
```

### Convenzione di denominazione dei file SD

| Nome file su SD | Ruolo |
|---|---|
| `esp3dfw.bin` | Immagine firmware da flashare (input) |
| `esp3dfw.ok` | Rinominato dopo un flash del firmware riuscito |
| `esp3dfw.bad` | Rinominato dopo un flash del firmware non riuscito |
| `ui_resources.bin` | Immagine delle risorse UI da flashare (input) |
| `ui_resources.ok` | Rinominato dopo un flash delle risorse riuscito |
| `ui_resources.bad` | Rinominato dopo un flash delle risorse non riuscito |

---

## Registrazione dei log

Il modulo utilizza due meccanismi di registrazione:

| Macro / Funzione | Origine | Attiva quando |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | `factory_log.h` | `FACTORY_LOG_LEVEL > 0` (tempo di compilazione) |
| `ESP_LOGE(TAG, ...)` | ESP-IDF `esp_log.h` | Sempre (gli errori non vengono mai soppressi) |
| `sdmmc_card_print_info(stdout, card)` | `sdmmc_cmd.h` | `FACTORY_LOG_LEVEL > 0` |

All'avvio di `app_main()`, `factory_log_silence_sd_stack()` imposta tutti i tag di log ESP-IDF relativi a SD (`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`) su `ESP_LOG_NONE`. Questo impedisce allo stack SD di ESP-IDF di inondare la console UART durante il normale funzionamento del menu di recupero. Gli errori di questo modulo emergono comunque perché `ESP_LOGE` bypassa la soppressione per tag al livello di severità `ERROR`.

---

## Scelte di progettazione

### Bus SPI mai deinizializzato

`sdcard_unmount()` omette intenzionalmente una chiamata a `spi_bus_free()`. Il commento nel sorgente riporta:
> *"Mantieni il bus SPI inizializzato — liberarlo può interferire con lo SPI del TFT. Il bus verrà riutilizzato al prossimo montaggio."*

In questa scheda specifica il TFT utilizza un bus RGB parallelo a 16 bit (non SPI), quindi il rischio di conflitto è inferiore rispetto alle schede con pannelli SPI. Tuttavia, la scelta deliberata di non liberare il bus viene mantenuta per due motivi:
1. **Coerenza** tra tutte le schede della famiglia BSP — lo stesso schema di `sdcard.c` compare in `pibot_pendant_v1_0`, `esp32s3_8048s043c`, `esp32s3_8048s050c` e in altre.
2. **Sicurezza** — varianti future della scheda o periferiche SPI aggiuntive non potrebbero essere interrotte accidentalmente dalla chiusura del bus.

Il vantaggio pratico è che i cicli ripetuti `mount → unmount → mount` (ad esempio, probe all'avvio e poi flash in un secondo momento) evitano il sovraccarico dovuto alla chiamata di nuovo a `spi_bus_initialize()`.

### `format_if_mount_failed = false`

L'app di fabbrica non deve mai formattare silenziosamente la scheda SD dell'operatore. Se il mount fallisce (scheda assente, formato errato, filesystem corrotto), viene restituito un errore al chiamante e mostrato a schermo. L'operatore deve preparare la scheda SD esternamente.

### `max_files = 4`

Limite conservativo. Durante le operazioni di fabbrica è aperto un solo file alla volta. Il margine extra protegge da allocazioni interne impreviste di descriptor di file da parte di ESP-IDF.

### Mount idempotente

`sdcard_mount()` verifica `card != NULL` prima di svolgere qualsiasi lavoro. Questo consente ai chiamanti di invocare il mount senza condizioni e senza gestioni aggiuntive, e rende l'API sicura in caso di futuri refactoring che potrebbero invocare il mount da più percorsi di codice.

---

## Controparte tra le schede

Un modulo di storage con **schema identico** è usato da altre schede di questa famiglia BSP. Il modulo fratello in `pibot_pendant_v1_0` è documentato in [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md). Le uniche differenze tra le schede sono le costanti dei pin in `hw_config.h` di ciascuna scheda e l'identificativo dell'host SPI: la logica di `sdcard.c` è funzionalmente identica su tutte le schede.

---

## Documentazione correlata

| Documento | Rilevanza |
|---|---|
| [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md) | Orchestratore principale — chiama `sdcard_mount`/`sdcard_unmount`, gestisce la logica OTA e di scrittura delle partizioni |
| [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) | Livello GFX — disegna le barre di avanzamento del flash durante le operazioni di aggiornamento SD |
| [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) | Livello di input — fornisce gli eventi di pulsante/encoder/touch che attivano le azioni SD |
| [`esp32s3_8048s070c_factory_app_tools`](esp32s3_8048s070c_factory_app_tools.md) | Script di flash lato PC per la programmazione iniziale di fabbrica |
| [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) | Livello BSP — usato solo dal firmware principale, non attivo durante l'app di fabbrica |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | Controparte sulla scheda PiBot Pendant (stesso schema, pin diversi) |
| `docs/Factory/` | Panoramica dell'architettura dell'app di fabbrica e del bootloader |
| `docs/ui_resources/development.md` | Formato binario della partizione `ui_resources` convalidato durante `action_sd_update_res` |
