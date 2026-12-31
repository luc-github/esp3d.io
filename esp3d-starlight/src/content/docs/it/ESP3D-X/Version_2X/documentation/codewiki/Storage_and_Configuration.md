---
title: "Modulo di archiviazione e configurazione"
---

# Modulo di archiviazione e configurazione

## Scopo

Il modulo `Storage_&_Configuration` (`main/modules/`) fornisce un accesso unificato e sicuro per la memoria a tutti i dati di archiviazione persistente e di configurazione della pulsantiera ESP32. Astrae i filesystem della memoria flash interna e della scheda SD dietro un'unica API di tipo POSIX, gestisce tutte le operazioni di aggiornamento del firmware e delle risorse con origine dalla scheda SD durante il boot, analizza i file di configurazione in stile INI e gestisce il polling opzionale dell'hardware dei sensori. Ogni altro modulo che legge o scrive file — handler HTTP, host GCode, schermata di aggiornamento, servizio di traduzione — passa attraverso questo livello.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph Consumers["Consumatori"]
        HTTP[Gestore HTTP]
        CMD[Comandi ESP\n720 / 740 / 780]
        GH[Host GCode]
        UI[Schermate file CNC]
        TRANS[Servizio di traduzione]
        MACRO[Gestore macro]
    end

    subgraph Storage_Configuration["Archiviazione e configurazione"]
        direction TB

        GFS["globalFs\nESP3DGlobalFileSystem\n(path router)\nmain/modules/filesystem/esp3d_globalfs.h"]

        subgraph Flash["Backend flash"]
            FLH["flashFs · ESP3DFlash\nmount: /fs\nmain/modules/filesystem/esp3d_flash.h"]
            FATFS["esp_flash_fatFs.cpp\nESP3D_FATFS_FEATURE"]
            LFSF["esp_flash_littleFs.cpp\nESP3D_LITTLEFS_FEATURE"]
        end

        subgraph SD["Backend SD (ESP3D_SD_CARD_FEATURE)"]
            SDDRV["sd · ESP3DSd\nmount: /sd\nmain/modules/filesystem/esp3d_sd.h"]
            SPI["esp_sd_spi.cpp\nSD_INTERFACE_TYPE=0"]
            SDIO["esp_sd_sdio.cpp\nSD_INTERFACE_TYPE=1"]
        end

        UPD["ESP3DUpdateService\nmain/modules/update/"]
        CFG["ESP3DConfigFile\nmain/modules/config_file/"]
        SEN["ESP3DSensor\nmain/modules/sensors/\n(dormiente - nessuna SKU attiva)"]
    end

    Consumers --> GFS
    GFS -->|"/fs/..."| FLH
    GFS -->|"/sd/..."| SDDRV
    FLH --> FATFS
    FLH --> LFSF
    SDDRV --> SPI
    SDDRV --> SDIO
    UPD --> GFS
    UPD --> CFG
    CFG --> GFS
```

---

## Dettaglio del sottomodulo

### 1. Filesystem — Router di percorsi a tre livelli

```mermaid
graph LR
    path([argomento del percorso]) --> pfx{Prefisso?}
    pfx -->|"/fs/..."| FLASH["flashFs\n(flash interno)"]
    pfx -->|"/sd/..."| SDCARD["sd\n(scheda SD)"]
    pfx -->|"/"| ROOT["radice virtuale\nelenca fs/ e sd/"]
    pfx -->|altro| ERR["NULL / false"]
```

**Livello 1 — Router** (`esp3d_globalfs.h`): esamina il prefisso del percorso e invia la richiesta al backend corretto. Espone un'uniforme API in stile POSIX (`open`, `close`, `exists`, `remove`, `rename`, `opendir`, `readdir`, `stat`, `getSpaceInfo`).

**Livello 2 — Backend**:
- `ESP3DFlash` (`esp3d_flash.h`): flash interna, punto di mount `/fs`, etichetta di partizione `flashfs`. Usa un contatore di nidificazione `uint16_t` per il controllo degli accessi.
- `ESP3DSd` (`esp3d_sd.h`): scheda SD, punto di mount `/sd`. Usa un `pthread_mutex_t` + contatore watchdog per accessi concorrenti e di lunga durata in sicurezza.

**Livello 3 — Implementazioni** (selezionate a tempo di compilazione, una per supporto):
- Flash: `esp_flash_fatFs.cpp` (`ESP3D_FATFS_FEATURE`) oppure `esp_flash_littleFs.cpp` (`ESP3D_LITTLEFS_FEATURE`)
- SD: `esp_sd_spi.cpp` (`SD_INTERFACE_TYPE=0`) oppure `esp_sd_sdio.cpp` (`SD_INTERFACE_TYPE=1`)

---

### 2. Servizio di aggiornamento

Eseguito **una sola volta all'avvio** prima che LVGL si avvii. Rileva ed esegue un aggiornamento con origine dalla scheda SD per ogni ciclo di avvio, in ordine di priorità:

```mermaid
flowchart LR
    P1["① firmware\nesp3dfw.bin\n→ partizione OTA"]
    P2["② configurazione\nesp3dcnf.ini\n→ NVS"]
    P3["③ risorse\nui_resources.bin\n→ partizione ui_resources"]
    P4["④ colori tema\nesp3dtheme.ini\n→ partizione ui_resources"]
    P5["⑤ pacchi lingua\n/ui_*.lng\n→ partizione ui_resources"]
    P6["⑥ patch risorse\n/esp3dres/*.bin|*.fnt\n→ partizione ui_resources"]
    P1 --> P2 --> P3 --> P4 --> P5 --> P6
```

Dopo ogni aggiornamento il file sorgente viene rinominato in `.ok` (successo, con i segreti offuscati per il file di configurazione) o `.bad` (errore) e il dispositivo riavvia. L'avanzamento viene inviato alla schermata di aggiornamento LVGL tramite `ESP3DValues`.

---

### 3. File di configurazione — parser INI

`ESP3DConfigFile` (`esp3d_config_file.h`) è un parser INI leggero che opera interamente su buffer di stack di dimensione fissa (nessuna allocazione sull'heap). Utilizzato da:

| Chiamante | File | Azione |
|---|---|---|
| Servizio di aggiornamento | `/sd/esp3dcnf.ini` | Analizza tutte le impostazioni → NVS; revoca con segreti mascherati |
| Servizio di traduzione | `/fs/*.lng` | Analizza le coppie chiave/valore della lingua |
| UIManager | `/sd/esp3dtheme.ini` | Analizza le sostituzioni dei token del tema |
| Manager delle macro | `/fs/macros.ini` | Analizza l'elenco di macro GCode memorizzate |

Due modalità: **scansione completa con callback** (`processingFunction_t`) oppure **ricerca di una singola chiave** (`processFile(section, key, buf, size)`). `revokeFile()` sostituisce in modo atomico l'originale con una copia sanificata che maschera le chiavi protette (password, token, PIN).

---

### 4. Sensori (dormienti)

`ESP3DSensor` (`esp3d_sensor.h`) gestisce l'interrogazione periodica di un sensore hardware selezionato a tempo di compilazione — DHT11/22, BMP280/BME280 o ADC analogico. I risultati vengono normalizzati in `ESP3DSensorData` ed esposti tramite il comando `[ESP210]` e mDNS. **Nessuna scheda attualmente abilita `SENSOR_SERVICE`**; si tratta di una base preparata per future SKU.

---

## Mappa delle dipendenze

```mermaid
graph TD
    GFS["globalFs\nESP3DGlobalFileSystem"]
    FLH["flashFs\nESP3DFlash"]
    SDDRV["sd\nESP3DSd"]
    UPD["ESP3DUpdateService"]
    CFG["ESP3DConfigFile"]
    SET["ESP3DSettings\n(NVS)"]
    RES["esp3d_resources\n(partizione ui_resources)"]
    VAL["ESP3DValues\n(observables)"]
    TRANS["ESP3DTranslationService"]
    UI_SCR["Schermata di aggiornamento\n(LVGL)"]

    UPD --> GFS
    UPD --> CFG
    UPD --> SET
    UPD --> RES
    UPD --> VAL
    CFG --> GFS
    TRANS --> CFG
    GFS --> FLH
    GFS --> SDDRV
    VAL --> UI_SCR
```

---

## Riferimento ai componenti principali

| Componente | File | Descrizione |
|---|---|---|
| `ESP3DGlobalFileSystem` | `main/modules/filesystem/esp3d_globalfs.h` | Facciata di instradamento dei percorsi — punto di ingresso preferito per tutte le chiamate |
| `ESP3DFlash` | `main/modules/filesystem/esp3d_flash.h` | Driver del filesystem flash interno |
| `ESP3DSd` | `main/modules/filesystem/esp3d_sd.h` | Driver del filesystem della scheda SD con watchdog e mutex |
| `esp3d_sd_config_t` | `main/modules/filesystem/esp3d_sd_config.h` | Struttura di configurazione dei pin e dell'interfaccia SD a livello di scheda |
| `ESP3DUpdateService` | `main/modules/update/esp3d_update_service.h` | Orchestratore dell'aggiornamento SD all'avvio |
| `ESP3DConfigFile` | `main/modules/config_file/esp3d_config_file.h` | Parser e revoker di file in stile INI |
| `ESP3DSensor` / `ESP3DSensorData` | `main/modules/sensors/esp3d_sensor.h` | Facciata di polling dei sensori (dormiente) |

## Documentazione correlata

- `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` — Protocollo del bus SD condiviso (passaggio di proprietà ESP32 ↔ MCU)
- `docs/guides/esp32_memory_constraints.md` — Budget dell'heap; regole di allocazione SD/flash
- `docs/guides/ui_resources_guide.md` — Formato della partizione delle risorse dell'interfaccia convalidato dal servizio di aggiornamento
- `docs/ui_resources/development.md` — Formato binario, struttura della partizione e meccanismo di patch
- `main/core/includes/esp3d_settings.h` — Impostazioni NVS lette dal servizio di aggiornamento e dal modulo dei sensori
- `main/modules/values/esp3d_values.h` — Sistema osservabile usato per il feedback sull'avanzamento dell'aggiornamento verso LVGL

## Moduli correlati

- [sensors](sensors.md)


## Documenti di progettazione (repository)

- [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)
- [update_ota.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/update_ota.md)
