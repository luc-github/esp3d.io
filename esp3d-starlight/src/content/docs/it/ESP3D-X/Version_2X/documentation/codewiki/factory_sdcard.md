---
title: "Modulo scheda SD Factory (`factory_sdcard`)"
---

# Modulo scheda SD Factory (`factory_sdcard`)

Il modulo `factory_sdcard` fornisce le operazioni di montaggio e smontaggio della scheda SD per l'Applicazione Factory. È l'unico livello di accesso all'archiviazione utilizzato durante gli aggiornamenti del firmware in modalità factory: l'app Factory monta la scheda, legge da essa i file binari (firmware, risorse dell'interfaccia), li flasha nelle partizioni appropriate e poi la smonta al termine.

Ogni scheda supportata fornisce il proprio `sdcard.c`, ma tutte le implementazioni sono **funzionalmente identiche**: accesso basato su SPI tramite `esp_vfs_fat` di ESP-IDF, con i numeri dei pin specifici della scheda iniettati attraverso `hw_config.h`.

---

## Indice

1. [Panoramica dell'architettura](#panoramica-dellarchitettura)
2. [Posizione del modulo nell'app Factory](#posizione-del-modulo-nellapp-factory)
3. [Schede supportate](#schede-supportate)
4. [API pubblica](#api-pubblica)
5. [Stato interno](#stato-interno)
6. [Flusso del processo di montaggio](#flusso-del-processo-di-mount)
7. [Progettazione della condivisione del bus SPI](#condivisione-del-bus-spi)
8. [Riferimento di configurazione (`hw_config.h`)](#riferimento-della-configurazione-hw_configh)
9. [Logging](#log)
10. [Dipendenze](#dipendenze)
11. [Moduli correlati](#moduli-correlati)

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "Applicazione di fabbrica"
        FM[factory_core / main.c<br/>app_main]
        FUA[factory_update_actions<br/>action_sd_update<br/>action_sd_update_res<br/>probe_sd_files]
        FSD[factory_sdcard<br/>sdcard_mount / sdcard_unmount]
        FGX[factory_graphics<br/>gfx_*]
    end

    subgraph "Stack ESP-IDF"
        SDSPI[driver/sdspi_host<br/>SDSPI_HOST_DEFAULT]
        SPIBUS[driver/spi_common<br/>spi_bus_initialize]
        VFSFAT[esp_vfs_fat<br/>esp_vfs_fat_sdspi_mount<br/>esp_vfs_fat_sdcard_unmount]
        SDMMC[sdmmc_cmd<br/>sdmmc_card_t]
    end

    subgraph "Hardware"
        SPI_HW[Bus SPI<br/>MOSI / MISO / CLK]
        CS[Pin CS]
        SD_CARD[Scheda SD<br/>Filesystem FAT]
    end

    FM --> FUA
    FUA -->|sdcard_mount / sdcard_unmount| FSD
    FUA -->|draw_progress / draw_result| FGX
    FSD --> VFSFAT
    FSD --> SDSPI
    FSD --> SPIBUS
    FSD --> SDMMC
    VFSFAT --> SPI_HW
    SDSPI --> CS
    SPI_HW --> SD_CARD
```

---

## Posizione del modulo nell'app Factory

L'applicazione factory viene eseguita come app ESP-IDF autonoma (separata dal firmware principale della pulsantiera). `factory_sdcard` si trova alla base della catena di chiamate dello storage: non sa quali file vengano letti; questa responsabilità appartiene a [`factory_update_actions`](factory_app.md).

```mermaid
graph LR
    A[app_main] --> B[factory_menu_system]
    B --> C[factory_input_dispatch]
    C --> D[factory_update_actions]
    D -->|"sdcard_mount()"| E[factory_sdcard]
    D -->|"action_sd_update / probe_sd_files"| F[Flasha le partizioni tramite esp_ota_*]
    D -->|"sdcard_unmount()"| E
    E -->|"SD_MOUNT_POINT ad es. /sdcard"| F
```

`factory_sdcard` viene chiamata da `factory_update_actions` per tre operazioni:

| Funzione chiamante | Chiamata a `factory_sdcard` |
|---|---|
| `probe_sd_files` | `sdcard_mount()` → scansione dei file → `sdcard_unmount()` |
| `action_sd_update` | `sdcard_mount()` → streaming del binario del firmware → `sdcard_unmount()` |
| `action_sd_update_res` | `sdcard_mount()` → streaming del binario delle risorse → `sdcard_unmount()` |

---

## Schede supportate

Tutte le schede elencate di seguito usano la stessa implementazione di `sdcard_mount` / `sdcard_unmount`. Le assegnazioni dei pin sono diverse e sono controllate interamente tramite il file `hw_config.h` di ciascuna scheda.

| Scheda | Percorso del file |
|---|---|
| `esp32_2432s028r` | `boards/esp32_2432s028r/Factory/main/sdcard.c` |
| `esp32_3248s035c` | `boards/esp32_3248s035c/Factory/main/sdcard.c` |
| `esp32_3248s035r` | `boards/esp32_3248s035r/Factory/main/sdcard.c` |
| `esp32s3_4827s043c` | `boards/esp32s3_4827s043c/Factory/main/sdcard.c` |
| `esp32s3_8048_touch_lcd_7` | `boards/esp32s3_8048_touch_lcd_7/Factory/main/sdcard.c` |
| `esp32s3_8048s043c` | `boards/esp32s3_8048s043c/Factory/main/sdcard.c` |
| `esp32s3_8048s050c` | `boards/esp32s3_8048s050c/Factory/main/sdcard.c` |
| `esp32s3_8048s070c` | `boards/esp32s3_8048s070c/Factory/main/sdcard.c` |
| `esp32s3_bzm_tft35_gt911` | `boards/esp32s3_bzm_tft35_gt911/Factory/main/sdcard.c` |
| `esp32s3_hmi43v3` | `boards/esp32s3_hmi43v3/Factory/main/sdcard.c` |
| `esp32s3_zx3d50ce02s_usrc_4832` | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/sdcard.c` |
| `pibot_pendant_v1_0` | `boards/pibot_pendant_v1_0/Factory/main/sdcard.c` |

---

## API pubblica

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

Monta la scheda SD sul FAT VFS in `SD_MOUNT_POINT`.

**Comportamento:**
- **Idempotente**: restituisce `ESP_OK` immediatamente se la scheda è già montata (`card != NULL`).
- Inizializza il bus SPI solo alla prima chiamata (protetto da `spi_bus_inited`).
- Monta usando `esp_vfs_fat_sdspi_mount()` con `format_if_mount_failed = false` — la scheda **non viene mai formattata** dall'applicazione factory.
- Abilita il controllo dello stato del disco (`disk_status_check_enable = true`).
- Consente fino a 4 file aperti contemporaneamente.
- Stampa le informazioni sulla scheda su stdout quando `FACTORY_LOG_LEVEL` è diverso da zero.

**Restituisce:**

| Valore | Significato |
|---|---|
| `ESP_OK` | Scheda montata correttamente (o già montata) |
| `ESP_ERR_*` (da `spi_bus_initialize`) | Inizializzazione del bus SPI non riuscita |
| `ESP_ERR_*` (da `esp_vfs_fat_sdspi_mount`) | Montaggio non riuscito (scheda assente, errore di formattazione, ecc.) |

Chiama il codice può chiamare `sdcard_mount()` più volte in sicurezza: le chiamate duplicate non fanno nulla.

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

Smonta la scheda SD dal VFS. Il periferico del bus SPI viene **lasciato inizializzato** intenzionalmente dopo lo smontaggio (vedi [Condivisione del bus SPI](#condivisione-del-bus-spi)).

**Comportamento:**
- Nessuna operazione se `card == NULL` (non montata al momento).
- Chiama `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)`.
- Reimposta `card` a `NULL`.
- **Non** chiama `spi_bus_free()`.

---

## Stato interno

Il modulo utilizza due variabili statiche di scope del file, il che rende l'implementazione non rientrante (accettabile — l'app factory è a task singolo):

```c
static sdmmc_card_t *card = NULL;    // NULL = not mounted
static bool spi_bus_inited = false;  // true once spi_bus_initialize() succeeds
```

```mermaid
stateDiagram-v2
    [*] --> Unmounted : accensione

    Unmounted --> BusInit : sdcard_mount()\n[spi_bus_inited == false]
    BusInit --> Mounted : esp_vfs_fat_sdspi_mount() OK
    BusInit --> Unmounted : spi_bus_initialize() FAIL

    Unmounted --> Mounted : sdcard_mount()\n[spi_bus_inited == true]
    Mounted --> Mounted : sdcard_mount()\n[card != NULL - nessuna operazione]
    Mounted --> Unmounted : sdcard_unmount()
    Unmounted --> Unmounted : sdcard_unmount()\n[card == NULL - nessuna Operazione]

    note right of Mounted
        spi_bus_inited resta true
        anche dopo lo smontaggio
    end note
```

---

## Flusso del processo di mount

```mermaid
flowchart TD
    A([sdcard_mount chiamato]) --> B{card != NULL?}
    B -- Sì --> C([return ESP_OK\nGià montata])
    B -- No --> D{spi_bus_inited?}

    D -- No --> E["spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)"]
    E --> F{ret == ESP_OK?}
    F -- No --> G([return ret\nInizializzazione SPI non riuscita])
    F -- Sì --> H[spi_bus_inited = true]

    D -- Sì --> I
    H --> I["esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, &host, &slot_config, &mount_config, &card)"]

    I --> J{ret == ESP_OK?}
    J -- No --> K([return ret\nMount failed])
    J -- Sì --> L{FACTORY_LOG_LEVEL != 0?}
    L -- Sì --> M[sdmmc_card_print_info stdout]
    L -- No --> N
    M --> N([return ESP_OK])
```

---

## Condivisione del bus SPI

Molte schede condividono lo stesso bus SPI tra il driver del display TFT e la scheda SD. L'app factory inizializza il display prima ancora di accedere alla scheda SD.

**Vincolo chiave**: chiamare `spi_bus_free()` dopo lo smontaggio della scheda SD distruggerebbe il bus SPI condiviso, causando il malfunzionamento del driver del display in ogni ridisegno successivo (barre di avanzamento, schermate di risultato, ecc.).

**Soluzione**: `sdcard_unmount()` non chiama mai `spi_bus_free()`. Il flag `spi_bus_inited` garantisce che il bus venga inizializzato una sola volta per ciclo di alimentazione. Il bus resta attivo per l'intera durata dell'app factory.

```mermaid
sequenceDiagram
    participant App as App di fabbrica (main)
    participant LCD as Driver LCD (SPI)
    participant SDCard as factory_sdcard
    participant SPI as Hardware del bus SPI

    App->>LCD: lcd_init() - acquisisce il bus SPI
    App->>SDCard: sdcard_mount()
    SDCard->>SPI: spi_bus_initialize() [solo prima chiamata]
    SDCard-->>App: ESP_OK

    App->>SDCard: [legge i file firmware tramite FAT VFS]
    App->>SDCard: sdcard_unmount()
    Note over SDCard,SPI: spi_bus_free() volutamente NON chiamata
    SDCard-->>App: completato

    App->>LCD: draw_progress(), draw_result()
    Note over LCD,SPI: LCD ancora funzionante - bus intatto
```

> **Nota**: questa progettazione è specifica del contesto dell'app factory. Il firmware principale della pulsantiera gestisce la condivisione della scheda SD tramite un meccanismo di arbitraggio diverso — vedi [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md).

---

## Riferimento della configurazione (`hw_config.h`)

Ogni scheda fornisce un `hw_config.h` che definisce le costanti utilizzate da `sdcard.c`. Tutti i simboli seguenti devono essere presenti:

| Simbolo | Tipo | Descrizione |
|---|---|---|
| `SD_MOSI` | `int` / `gpio_num_t` | Numero GPIO SPI MOSI |
| `SD_MISO` | `int` / `gpio_num_t` | Numero GPIO SPI MISO |
| `SD_CLK` | `int` / `gpio_num_t` | Numero GPIO del clock SPI |
| `SD_CS` | `int` / `gpio_num_t` | Numero GPIO del chip-select della scheda SD |
| `SD_SPI_HOST` | `spi_host_device_t` | Periferico SPI (ad es. `SPI2_HOST`, `SPI3_HOST`) |
| `SD_FREQ_KHZ` | `int` | Frequenza massima del clock SPI in kHz (ad es. `4000`) |
| `SD_MOUNT_POINT` | `const char *` | Stringa del percorso di mount VFS (ad es. `"/sdcard"`) |

Queste sono le **uniche** differenze specifiche della scheda: il corpo di `sdcard.c` è completamente indipendente dalla scheda.

---

## Log

| Macro / chiamata | Attiva quando | Scopo |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | `FACTORY_LOG_LEVEL != 0` | Messaggi di debug: tentativo di mount, successo, conferma di unmount. Disattivati nelle build di produzione da `factory_log_silence_sd_stack`. |
| `ESP_LOGE(TAG, ...)` | Sempre | Errore grave: fallimento dell'inizializzazione del bus SPI — sempre visibile indipendentemente da `FACTORY_LOG_LEVEL`. |
| `ESP_LOGW(TAG, ...)` | Sempre | Avviso: fallimento del mount (scheda assente, errore del filesystem, ecc.). |
| `sdmmc_card_print_info(stdout, card)` | `#if FACTORY_LOG_LEVEL` | Stampa la capacità della scheda, la classe di velocità e il CID in caso di mount riuscito. |

Vedi [`factory_logging`](factory_app.md) per sapere come sono definiti `FACTORY_LOGD` e `factory_log_silence_sd_stack` e come sopprimono l'output dettagliato dello stack SD di ESP-IDF durante il normale funzionamento factory.

---

## Dipendenze

```mermaid
graph LR
    subgraph "factory_sdcard"
        SC["sdcard.c<br/>sdcard_mount()<br/>sdcard_unmount()"]
    end

    subgraph "ESP-IDF"
        VF["esp_vfs_fat<br/>esp_vfs_fat_sdspi_mount<br/>esp_vfs_fat_sdcard_unmount"]
        SH["driver/sdspi_host<br/>sdspi_device_config_t<br/>SDSPI_HOST_DEFAULT"]
        SB["driver/spi_common<br/>spi_bus_initialize<br/>spi_bus_config_t"]
        SM["sdmmc_cmd<br/>sdmmc_card_t<br/>sdmmc_card_print_info"]
        EL["esp_log<br/>ESP_LOGE / ESP_LOGW"]
    end

    subgraph "Livello scheda"
        HW["hw_config.h<br/>SD_MOSI, SD_MISO, SD_CLK<br/>SD_CS, SD_SPI_HOST<br/>SD_FREQ_KHZ, SD_MOUNT_POINT"]
    end

    subgraph "App di fabbrica"
        FL["factory_log.h<br/>FACTORY_LOGD<br/>FACTORY_LOG_LEVEL"]
    end

    SC --> VF
    SC --> SH
    SC --> SB
    SC --> SM
    SC --> EL
    SC --> HW
    SC --> FL
```

**API ESP-IDF utilizzate:**

| API | Header | Scopo |
|---|---|---|
| `spi_bus_initialize()` | `driver/spi_common.h` | Inizializza la periferica del bus SPI (una volta per ciclo di alimentazione) |
| `SDSPI_DEVICE_CONFIG_DEFAULT()` | `driver/sdspi_host.h` | Inizializza la configurazione dello slot SD SPI ai valori predefiniti sicuri |
| `SDSPI_HOST_DEFAULT()` | `driver/sdspi_host.h` | Inizializza la configurazione dell'host SDSPI ai valori predefiniti sicuri |
| `esp_vfs_fat_sdspi_mount()` | `esp_vfs_fat.h` | Monta il filesystem FAT su SPI nel VFS |
| `esp_vfs_fat_sdcard_unmount()` | `esp_vfs_fat.h` | Smonta correttamente il filesystem FAT dal VFS |
| `sdmmc_card_print_info()` | `sdmmc_cmd.h` | Stampa le informazioni sulla scheda su stdout (solo build di debug) |

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [`factory_update_actions`](factory_app.md) | **Chiamante principale** — racchiude ogni operazione di flash basata su SD con `sdcard_mount()` / `sdcard_unmount()` |
| [`factory_logging`](factory_app.md) | Fornisce la macro `FACTORY_LOGD` e `factory_log_silence_sd_stack` usate all'interno di `sdcard.c` |
| [`factory_lcd_drivers`](factory_app.md) | Condivide il bus SPI su molte schede — è il motivo per cui `spi_bus_free()` non viene mai chiamata allo smontaggio |
| [`factory_core`](factory_app.md) | Entry point di primo livello dell'app factory; governa il ciclo di vita completo mount → flash → unmount |
| [`bsp_bus_drivers`](Hardware_Peripheral_Drivers.md) | Astrazione del bus SPI/I2C del firmware principale — **non utilizzata** dall'app factory; la factory gestisce SPI direttamente |
| [`filesystem` (firmware principale)](Core_Platform_and_Infrastructure.md) | Astrazione SD del firmware principale (`esp3d_sd.h`, `esp_sd_spi.cpp`) — percorso di codice e ciclo di vita diversi; vedi [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) per i dettagli sulla coesistenza |
