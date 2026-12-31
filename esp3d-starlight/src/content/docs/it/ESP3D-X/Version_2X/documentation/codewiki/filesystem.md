---
title: "Modulo del filesystem"
---

# Modulo del filesystem

Il modulo del filesystem fornisce un'astrazione di storage unificata e basata sui percorsi per il firmware della pulsantiera ESP3D. Si articola su tre livelli — un router di percorsi globale, i driver di backend per supporto e le implementazioni specifiche della piattaforma — così che ogni utilizzatore (handler HTTP, comandi ESP, schermate dell'interfaccia CNC, servizio di aggiornamento) lavori attraverso un'unica API coerente e simile a POSIX, indipendentemente dal fatto che i dati risiedano nella flash interna o su una scheda SD.

---

## Indice

1. [Panoramica dell'architettura](#panoramica-dellarchitettura)
2. [Livello 1 — Router globale (`ESP3DGlobalFileSystem`)](#livello-1--router-globale-esp3dglobalfilesystem)
3. [Livello 2 — Driver di backend](#livello-2--driver-di-backend)
   - [Driver flash (`ESP3DFlash`)](#driver-flash-esp3dflash)
   - [Driver scheda SD (`ESP3DSd`)](#driver-della-scheda-sd-esp3dsd)
4. [Livello 3 — Implementazioni per piattaforma](#livello-3--implementazioni-della-piattaforma)
   - [Flash: FatFS](#flash-fatfs-esp_flash_fatfscpp)
   - [Flash: LittleFS](#flash-littlefs-esp_flash_littlefscpp)
   - [SD: SPI](#sd-spi-esp_sd_spicpp)
   - [SD: SDIO](#sd-sdio-esp_sd_sdiocpp)
5. [Convenzioni sui percorsi](#convenzioni-sui-percorsi)
6. [Flag di funzionalità e selezione della build](#flag-di-funzionalità-e-selezione-della-build)
7. [Configurazione della scheda SD](#configurazione-della-scheda-sd)
8. [Controllo degli accessi e concorrenza](#controllo-degli-accessi-e-concorrenza)
9. [SD condivisa (opzionale)](#sd-condivisa-opzionale)
10. [Diagrammi del flusso di dati](#diagrammi-del-flusso-di-dati)
11. [Istanze globali](#istanze-globali)
12. [Riferimento dell'API](#riferimento-dellapi)
13. [Utilizzatori](#consumatori)
14. [Documentazione correlata](#documentazione-correlata)

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph Consumers
        HTTP[HTTP Service\nHandlers]
        CMD[ESP Commands\n720 / 740 / 780]
        UI[CNC File Screens\ngrbl / fluidnc / grblhal]
        UPD[Servizio di aggiornamento]
        TRANS[Servizio di traduzione]
    end

    GFS["globalFs\nESP3DGlobalFileSystem\n(path router)"]

    subgraph Flash_Backend["Backend flash"]
        FLH["flashFs  •  ESP3DFlash\nmount: /fs\npartition: flashfs"]
        subgraph Flash_Impl["(selezione a tempo di compilazione)"]
            FATFS[esp_flash_fatFs.cpp\nESP3D_FATFS_FEATURE]
            LFSF[esp_flash_littleFs.cpp\nESP3D_LITTLEFS_FEATURE]
        end
    end

    subgraph SD_Backend["Backend SD  (ESP3D_SD_CARD_FEATURE)"]
        SD["sd  •  ESP3DSd\nmount: /sd"]
        subgraph SD_Impl["(selezione in fase di compilazione)"]
            SPI[esp_sd_spi.cpp\nSD_INTERFACE_TYPE == 0]
            SDIO[esp_sd_sdio.cpp\nSD_INTERFACE_TYPE == 1]
        end
    end

    HTTP & CMD & UI & UPD & TRANS --> GFS
    GFS -->|"/fs/..."| FLH
    GFS -->|"/sd/..."| SD
    FLH --> FATFS
    FLH --> LFSF
    SD --> SPI
    SD --> SDIO
```

Il modulo segue una rigorosa separazione delle responsabilità:

| Livello | Classe | File | Responsabilità |
|------|-------|------|----------------|
| 1 | `ESP3DGlobalFileSystem` | `esp3d_globalfs.h/.cpp` | Ispeziona il prefisso del percorso, instrada verso il backend corretto |
| 2a | `ESP3DFlash` | `esp3d_flash.h` | Ciclo di vita del flash, stato, API POSIX |
| 2b | `ESP3DSd` | `esp3d_sd.h` | Ciclo di vita della SD, stato, watchdog, API POSIX |
| 3a | *(impl FatFS)* | `flash/esp_flash_fatFs.cpp` | Montaggio/smontaggio/operazioni tramite `esp_vfs_fat` + wear leveling |
| 3a | *(impl LittleFS)* | `flash/esp_flash_littleFs.cpp` | Montaggio/smontaggio/operazioni tramite `esp_littlefs` |
| 3b | *(impl SPI)* | `sd/esp_sd_spi.cpp` | SD tramite `sdspi` + `esp_vfs_fat` |
| 3b | *(impl SDIO)* | `sd/esp_sd_sdio.cpp` | SD tramite `sdmmc` + `esp_vfs_fat` |

---

## Livello 1 — Router globale (`ESP3DGlobalFileSystem`)

**File:** `main/modules/filesystem/esp3d_globalfs.h` / `esp3d_globalfs.cpp`  
**Istanza globale:** `globalFs`

`ESP3DGlobalFileSystem` è un sottile livello di instradamento dei percorsi. Espone la stessa API di tipo POSIX dei driver di backend, ma risolve ogni chiamata verso il backend corretto ispezionando il prefisso del percorso.

### Risoluzione del percorso

```mermaid
flowchart LR
    path([argomento del percorso]) --> pfx{Prefisso?}
    pfx -->|"/fs/..."| FLASH["flashFs\n(strip /fs prefix)"]
    pfx -->|"/sd/..."| SDCARD["sd\n(strip /sd prefix)"]
    pfx -->|"/"| ROOT["virtual root\n(in-memory dirent)"]
    pfx -->|altro| ERR["restituisce NULL / false"]
```

`getFSType(const char *path)` implementa questa logica confrontando il percorso con `rootDirsHeaders[]`:

```c
const char *rootDirsHeaders[] = { "/fs/", "/sd/" };   // ESP3D_FLASH_FS_HEADER, ESP3D_SD_FS_HEADER
```

Durante l'instradamento verso un backend, il prefisso viene rimosso — cioè `/fs/config.ini` diventa `/config.ini` prima di essere inoltrato a `flashFs`.

### Root virtuale (`/`)

La root virtuale presenta tutti i filesystem montati come voci di directory senza toccare la memoria reale. Il router mantiene un'unica coppia statica `DIR _rootDir` e `dirent _rootEntry`; non è sicuro in caso di accesso concorrente con più chiamanti simultanei di `opendir` sulla root, il che è accettabile perché il firmware non elenca mai la root da più di un task alla volta.

```
/ (virtual root)
├── fs/    →  flashFs  (always present)
└── sd/    →  sd       (only when ESP3D_SD_CARD_FEATURE)
```

Le voci DIR sono identificate internamente tramite costanti uniche di marcatore, così che `closedir` / `readdir` / `rewinddir` sappiano a quale backend inoltrare la richiesta:

| Constante | Valore | Backend |
|---|---|---|
| `GLOBAL_ROOT_DIR_ID` | 8888 | radice virtuale |
| `GLOBAL_FLASH_DIR_ID` | 1111 | `flashFs` |
| `GLOBAL_SD_DIR_ID` | 2222 | `sd` |

---

## Livello 2 — Driver di backend

Entrambi i driver di backend condividono una superficie di API pubblica identica; la differenza risiede nelle meccaniche del ciclo di vita.

### Driver flash (`ESP3DFlash`)

**File:** `main/modules/filesystem/esp3d_flash.h`  
**Istanza globale:** `flashFs`  
**Punto di mount:** `/fs`  
**Etichetta della partizione:** `flashfs`

#### Macchina a stati

```mermaid
stateDiagram-v2
    [*] --> idle: begin() / mount() OK
    idle --> busy: accessFS()
    busy --> idle: releaseFS() (annidamento = 0)
    busy --> busy: accessFS() annidato
    idle --> unknown: errore
    unknown --> idle: tentativo di mount()
```

| Stato | Significato |
|---|---|
| `idle` | Montata, nessun accessor attivo |
| `busy` | Uno o più chiamanti bloccati all'interno di `accessFS()` / `releaseFS()` |
| `unknown` | Inizializzazione non riuscita |

`_access_nesting` è un contatore `uint16_t` che consente chiamate `accessFS()` nidificate dallo stesso sottosistema. `releaseFS()` lo decrementa; il filesystem torna a `idle` solo quando il contatore raggiunge zero.

#### Metodi principali

| Metodo | Descrizione |
|---|---|
| `begin()` | Monta e memorizza nella cache le informazioni sullo spazio; idempotente |
| `mount()` | Chiama il backend VFS selezionato a tempo di compilazione |
| `unmount()` | Chiama `onBeforeUnmount()` e poi deregistra il VFS |
| `format()` | Smonta, formatta la partizione, rimonta |
| `accessFS()` | Incrementa `_access_nesting`; blocca lo smontaggio concorrente |
| `releaseFS()` | Decrementa `_access_nesting` |
| `getSpaceInfo()` | Restituisce i byte totali/usati/liberi; memorizza il risultato nella cache a meno che `refreshStats=true` |

---

### Driver della scheda SD (`ESP3DSd`)

**File:** `main/modules/filesystem/esp3d_sd.h`  
**Istanza globale:** `sd`  
**Punto di mount:** `/sd`  
**Formato:** FAT (tramite `esp_vfs_fat`)

#### Macchina a stati

```mermaid
stateDiagram-v2
    [*] --> not_present: begin() - scheda non trovata
    [*] --> idle: begin() + mount() OK
    not_present --> idle: accessFS() + mount() riuscito
    idle --> busy: accessFS()
    busy --> idle: releaseFS()
    idle --> not_present: scheda rimossa / unmount()
    idle --> unknown: errore critico
```

| Stato | Significato |
|---|---|
| `idle` | Montato, nessun accessor attivo |
| `not_present` | Scheda assente o non montata |
| `busy` | Un accessor attivo detiene il bus |
| `unknown` | Errore non recuperabile |

#### Watchdog

`ESP3DSd` mantiene un timestamp di acquisizione (`_acquireTimestamp`). Qualsiasi operazione che mantiene un file aperto per un periodo prolungato — come lo streaming GCode mentre un lavoro è in pausa — chiama `refreshWatchdog()` per riarmare il timer. Se il watchdog scade senza essere aggiornato, il driver può rilasciare forzatamente la SD per consentire ad altri sottosistemi di accedervi. Questo aspetto è considerato specificamente nel [flusso di streaming dell'host GCode](gcode_host.md).

#### Mutex

Tutte le transizioni di stato — `accessFS()`, `releaseFS()`, reset del watchdog e passaggi di controllo della SD condivisa — sono serializzate da `pthread_mutex_t _state_mutex`. Questo rende `ESP3DSd` sicuro da chiamare da task FreeRTOS diversi in esecuzione su core diversi.

#### Metodi principali (oltre l'API condivisa)

| Metodo | Descrizione |
|---|---|
| `configure(config)` | Inietta la `esp3d_sd_config_t` specifica della scheda |
| `begin()` | Inizializza il bus SPI o l'host SDIO; **non** monta |
| `getSPISpeedDivider()` | Restituisce l'attuale divisore di velocità SPI |
| `setSPISpeedDivider()` | Regola il divisore di clock SPI in fase di esecuzione |
| `refreshWatchdog()` | Riarma il watchdog di accesso |

---

## Livello 3 — Implementazioni della piattaforma

I file del Livello 3 implementano i metodi `ESP3DFlash` o `ESP3DSd` per una specifica interfaccia hardware. Solo una implementazione per supporto viene compilata nel firmware, controllata dalle guardie del preprocessor.

### Flash: FatFS (`esp_flash_fatFs.cpp`)

**Guardia:** `#if ESP3D_FATFS_FEATURE`

Utilizza lo stack FAT + wear-levelling di ESP-IDF:

```
esp_vfs_fat_spiflash_mount_rw_wl()  →  wl_handle_t  →  standard VFS calls
```

- Etichetta della partizione: `"flashfs"` sulla partizione `flashfs`
- Lunghezza massima del percorso: `CONFIG_FATFS_MAX_LFN`
- Informazioni sullo spazio: tramite `f_getfree("0:", ...)`
- Formattazione: `esp_vfs_fat_spiflash_format_rw_wl()` seguita dal rimontaggio

### Flash: LittleFS (`esp_flash_littleFs.cpp`)

**Protezione:** `#if ESP3D_LITTLEFS_FEATURE`

Utilizza il porting di LittleFS di ESP-IDF:

```
esp_vfs_littlefs_register()  →  standard VFS calls
```

- Stessa etichetta della partizione `"flashfs"`, stesso punto di mount `/fs`
- `grow_on_mount = true` — si espande sullo spazio disponibile della partizione al primo avvio
- Lunghezza massima del percorso: `CONFIG_LITTLEFS_OBJ_NAME_LEN`
- Informazioni sullo spazio: tramite `esp_littlefs_info()`

Entrambe le implementazioni flash condividono un helper locale `flash_vfs_path()` che normalizza i percorsi in ingresso, prevenendo i bug con prefissi doppi quando un chiamante passa un percorso VFS completo come `/fs/config.ini` invece di un percorso relativo.

### SD: SPI (`esp_sd_spi.cpp`)

**Protezione:** `#if SD_INTERFACE_TYPE == 0`

```
spi_bus_initialize()  →  esp_vfs_fat_sdspi_mount()  →  standard VFS calls
```

- Host SPI selezionato da `_config->spi.host` (SPI2 / SPI3)
- Velocità: `_config->freq / 1000 / speed_divider` kHz — divisore caricato a runtime da NVS tramite `ESP3DSettings`
- `disk_status_check_enable = true` — aiuta a rilevare le schede rimosse senza lo smontaggio
- `_resetWatchdog()` chiamato a ogni `open()` e `readdir()`

### SD: SDIO (`esp_sd_sdio.cpp`)

**Guardia:** `#if SD_INTERFACE_TYPE == 1`

```
sdmmc_host (SDMMC_HOST_DEFAULT)  →  esp_vfs_fat_sdmmc_mount()  →  standard VFS calls
```

- Sui chip con matrice GPIO (ad es. ESP32-S3): CLK/CMD/D0–D3 sono assegnabili liberamente tramite `_config->sdio.*`
- Larghezza del bus a 1 o 4 bit tramite `_config->sdio.bit_width`
- `SDMMC_SLOT_FLAG_INTERNAL_PULLUP` abilitata per impostazione predefinita

---

## Convenzioni sui percorsi

| Percorso | Risolto in | Note |
|---|---|---|
| `/` | Radice virtuale | Elenca `fs/` e opzionalmente `sd/` |
| `/fs` | `flashFs.mount_point()` | Directory principale della flash |
| `/fs/config.ini` | File su flash | Prefisso rimosso prima della chiamata al backend |
| `/sd` | `sd.mount_point()` | Directory principale della scheda SD |
| `/sd/job.nc` | File su SD | Prefisso rimosso prima della chiamata al backend |

**Dettaglio della rimozione del prefisso:** `&path[strlen(ESP3D_FLASH_FS_HEADER) - 1]` — il `- 1` conserva lo `/` iniziale, così che il backend riceva un percorso POSIX assoluto come `/config.ini` invece di un semplice `config.ini`.

---

## Flag di funzionalità e selezione della build

```mermaid
graph LR
    subgraph CMake["CMakeLists.txt / sdkconfig"]
        F1[ESP3D_FATFS_FEATURE]
        F2[ESP3D_LITTLEFS_FEATURE]
        F3[ESP3D_SD_CARD_FEATURE]
        F4[SD_INTERFACE_TYPE]
        F5[ESP3D_SD_SHARED_FEATURE]
    end

    F1 -->|ON| FATFS[Implementazione flash FatFS]
    F2 -->|ON| LFS[Implementazione flash LittleFS]
    F3 -->|ON| SDENA[Backend SD compilato]
    F4 -->|0| SPI[Implementazione SPI SD]
    F4 -->|1| SDIO[Implementazione SDIO SD]
    F5 -->|ON| SHARED[Coordinazione del bus condiviso]
```

> ⚠️ `ESP3D_FATFS_FEATURE` e `ESP3D_LITTLEFS_FEATURE` sono mutuamente esclusivi: per ogni build può essere attivo solo uno. Il sistema di build lo impone tramite `cmake/sanity_check.cmake`.

---

## Configurazione della scheda SD

`esp3d_sd_config_t` (definito in `esp3d_sd_config.h`) è una struttura basata su union che copre entrambe le interfacce in un unico layout di memoria, risparmiando RAM sull'ESP32 con memoria limitata:

```c
typedef struct {
    uint8_t    interface_type;   // 0 = SPI, 1 = SDIO
    gpio_num_t detect_pin;       // GPIO_NUM_NC if unused
    uint8_t    detect_value;     // 0 = active-low, 1 = active-high
    uint32_t   freq;             // Hz  (e.g. 20 000 000 for SPI)
    union {
        struct {
            gpio_num_t mosi, miso, clk, cs;
            uint8_t    host;           // SPI2_HOST / SPI3_HOST
            uint8_t    speed_divider;  // runtime-adjustable via ESP3DSettings
            int        max_transfer_sz;
            uint32_t   allocation_size;
        } spi;
        struct {
            gpio_num_t cmd, clk, d0, d1, d2, d3;
            uint8_t    bit_width;      // 1 or 4
        } sdio;
    };
} esp3d_sd_config_t;
```

Il livello BSP per ogni scheda supportata (`boards/<board>/components/bsp/board_init.c`) popola questa struttura e chiama `sd.configure(&config)` durante `board_init()`. Vedi [bsp_board_initialization.md](bsp_board_initialization.md) per le assegnazioni dei pin specifiche della scheda.

---

## Controllo degli accessi e concorrenza

I due backend utilizzano strategie di sincronizzazione diverse, adeguate alle loro caratteristiche hardware.

### Accesso alla memoria flash (contatore di annidamento)

```mermaid
sequenceDiagram
    participant A as Compito A
    participant B as Compito B (ad es. upload HTTP)
    participant F as flashFs

    A->>F: accessFS()   → _access_nesting = 1
    B->>F: accessFS()   → _access_nesting = 2
    A->>F: releaseFS()  → _access_nesting = 1
    B->>F: releaseFS()  → _access_nesting = 0 (idle)
```

Flash usa un contatore `uint16_t _access_nesting` invece di un mutex. L'ipotesi è che le operazioni VFS su flash siano atomiche singolarmente al livello POSIX e che i chiamanti si coordinino a un livello superiore.

### Accesso SD (Mutex + Watchdog)

```mermaid
sequenceDiagram
    participant GH as Task GCode Host
    participant UI as Task UI
    participant SD as sd (ESP3DSd)

    GH->>SD: accessFS()  [blocco mutex → stato = busy]
    GH->>SD: open("job.nc")
    loop mentre il lavoro è in pausa
        GH->>SD: refreshWatchdog()
    end
    GH->>SD: close(fd)
    GH->>SD: releaseFS()  [stato = idle, sblocco mutex]
    UI->>SD: accessFS()  [ora riesce]
```

`pthread_mutex_t _state_mutex` garantisce che tutte le transizioni di stato, i reset del watchdog e i passaggi di consegna della SD condivisa siano atomici anche tra task FreeRTOS su core diversi.

---

## SD condivisa (opzionale)

Alcune schede condividono il bus SD tra l'ESP32 e un MCU esterno (ad es. una scheda controller CNC). Quando `ESP3D_SD_SHARED_FEATURE` è abilitato, `ESP3DSd` aggiunge una macchina a tre stati di proprietà sopra il modello di accesso standard:

```mermaid
stateDiagram-v2
    MCU_OWNS --> ACQUIRING: accessFS() richiesta
    ACQUIRING --> ESP_OWNS: MCU ha confermato il rilascio del bus
    ESP_OWNS --> MCU_OWNS: releaseFS() - MCU ha rimontato
```

| Stato condiviso | Descrizione |
|---|---|
| `MCU_OWNS` | Il MCU esterno possiede il bus; ESP32 deve attendere |
| `ACQUIRING` | Passaggio di controllo in corso; in attesa della conferma del MCU |
| `ESP_OWNS` | ESP32 ha l'accesso esclusivo alla SD |

Il BSP registra tre callback tramite `setMCUBusyCallback()`, `setMCUReleaseCallback()` e `setMCURemountCallback()` così che il driver possa interrogare il MCU e coordinare il passaggio di controllo prima di accedere al bus.

Per la specifica completa del protocollo consulta il documento `shared_sd_mechanism` referenziato in [esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md).

---

## Diagrammi del flusso di dati

### Lettura di un file (ad esempio streaming di un lavoro GCode da SD)

```mermaid
sequenceDiagram
    participant GH as GCode Host
    participant GFS as globalFs
    participant SD as sd (ESP3DSd)
    participant VFS as ESP-IDF VFS / FAT

    GH->>GFS: accessFS("/sd/job.nc")
    GFS->>SD: accessFS(sd, "/sd/job.nc")
    SD-->>GFS: OK (mutex detenuto, stato = busy)
    GH->>GFS: open("/sd/job.nc", "r")
    GFS->>SD: open("/job.nc", "r")
    SD->>VFS: fopen("/sd/job.nc", "r")
    VFS-->>SD: FILE*
    SD-->>GFS: FILE*
    GFS-->>GH: FILE*
    loop lettura delle righe
        GH->>SD: refreshWatchdog()
        GH->>VFS: fgets / fread
    end
    GH->>GFS: close(fd, "/sd/job.nc")
    GFS->>SD: close(fd)
    GH->>GFS: releaseFS("/sd/job.nc")
    GFS->>SD: releaseFS()  [state = idle]
```

### Sequenza di mount del flash

```mermaid
sequenceDiagram
    participant MAIN as app_main / ESP3DX::begin()
    participant FL as flashFs (ESP3DFlash)
    participant IDF as ESP-IDF VFS

    MAIN->>FL: begin()
    FL->>FL: mount()
    alt ESP3D_FATFS_FEATURE
        FL->>IDF: esp_vfs_fat_spiflash_mount_rw_wl()\npartizione "flashfs" → /fs
        IDF-->>FL: OK + wl_handle
    else ESP3D_LITTLEFS_FEATURE
        FL->>IDF: esp_vfs_littlefs_register()\npartizione "flashfs" → /fs
        IDF-->>FL: OK
    end
    FL->>FL: getSpaceInfo() - memorizza le statistiche iniziali nella cache
    FL-->>MAIN: true (_mounted = true, _started = true)
```

---

## Istanze globali

| Simbolo | Tipo | Header | Descrizione |
|---|---|---|---|
| `flashFs` | `ESP3DFlash` | `esp3d_flash.h` | Filesystem flash interno, sempre presente |
| `sd` | `ESP3DSd` | `esp3d_sd.h` | Filesystem della scheda SD, compilato quando `ESP3D_SD_CARD_FEATURE` |
| `globalFs` | `ESP3DGlobalFileSystem` | `esp3d_globalfs.h` | Facade per l'instradamento dei percorsi — punto di ingresso preferito per tutte le chiamate |

Tutti e tre sono oggetti di scope del file allocati staticamente — nessuna allocazione sull'heap a runtime.

---

## Riferimento dell'API

Tutti e tre gli oggetti (`globalFs`, `flashFs`, `sd`) espongono la stessa interfaccia core di tipo POSIX. Le chiamate dovrebbero preferire sempre `globalFs`, così che l'instradamento dei percorsi sia trasparente.

### Ciclo di vita

| Metodo | Flash | SD | Note |
|---|---|---|---|
| `begin()` | ✅ | ✅ | Inizializza e monta |
| `mount()` | ✅ | ✅ | (Ri)monta il filesystem |
| `unmount()` | ✅ | ✅ | Svuota il buffer e stacca la VFS |
| `isMounted()` | ✅ | ✅ | Restituisce il flag `_mounted` |
| `format()` | ✅ | ❌ | Formattazione di basso livello e poi rimontaggio (solo flash) |
| `configure(cfg)` | ❌ | ✅ | Solo SD — inietta la configurazione dei pin della scheda prima di `begin()` |

### Controllo degli accessi

| Metodo | Descrizione |
|---|---|
| `accessFS(path)` | Richiede un accesso esclusivo o nidificato; deve essere sempre abbinato a `releaseFS` |
| `releaseFS(path)` | Rilascia la richiesta; porta lo stato a `idle` quando la nidificazione arriva a zero |
| `getState()` | Restituisce `ESP3DFsState` o `ESP3DSdState` |
| `refreshWatchdog()` | Solo SD — estende il mantenimento durante le operazioni sui file di lunga durata |

### Informazioni di archiviazione

| Metodo | Descrizione |
|---|---|
| `getSpaceInfo(total, used, free, refresh)` | Byte disponibili/usati/liberi; in cache salvo `refresh = true` |
| `getFileSystemName()` | Nome leggibile: `"LittleFS"`, `"FatFS"`, `"SDFat native"` |
| `maxPathLength()` | Lunghezza massima del nome file/percorso per questo FS |
| `mount_point()` | Restituisce `"/fs"` o `"/sd"` |
| `getFSType(path)` | Restituisce il valore dell'enum `ESP3DFileSystemType` |

### Operazioni su file e directory

| Metodo | Descrizione |
|---|---|
| `open(path, mode)` | Equivalente di `fopen` → `FILE*` |
| `close(fd)` / `close(fd, path)` | Equivalente di `fclose` (globalFs richiede `path` per instradare la chiamata) |
| `exists(path)` | `stat` + controllo → `bool` |
| `remove(path)` | `unlink` → `bool` |
| `rename(oldpath, newpath)` | Sposta/rinomina (solo sullo stesso filesystem; la rinomina cross-FS viene rifiutata) |
| `mkdir(path)` | Crea una directory |
| `rmdir(path)` | Rimuove una directory vuota |
| `stat(path, &st)` | POSIX `stat` → `int` |
| `opendir(path)` | `opendir` → `DIR*` |
| `closedir(dir)` | `closedir` → `int` |
| `readdir(dir)` | `readdir` → `dirent*` |
| `rewinddir(dir)` | Riporta lo stream della directory all'inizio |

---

## Consumatori

| Modulo consumatore | Cosa accede | Prefisso di percorso |
|---|---|---|
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — gestore dei file su flash | Serve/carica/elimina file su flash via HTTP | `/fs/` |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — gestore dei file SD | Serve/carica/elimina GCode e configurazione da SD | `/sd/` |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — gestore WebDAV | Elenchi di directory PROPFIND | entrambi |
| [esp3d_commands.md](esp3d_commands.md) — ESP720 | Elenco e operazioni sui file su flash | `/fs/` |
| [esp3d_commands.md](esp3d_commands.md) — ESP740 | Elenco e operazioni sui file SD | `/sd/` |
| [esp3d_commands.md](esp3d_commands.md) — ESP780 | Elenco del filesystem globale | `/` |
| [Storage_&_Configuration.md](Storage_and_Configuration.md) — Update Service | Legge le immagini del firmware e le risorse dell'interfaccia da SD | `/sd/` |
| [translations.md](translations.md) — Translation Service | Carica i blob dei pacchetti linguistici `.lng` | `/fs/` o `/sd/` |
| [gcode_host.md](gcode_host.md) — GCode Host | Trasmette in streaming i file di lavoro `.nc` | `/sd/` |
| [grbl_module.md](grbl_module.md), [fluidnc_module.md](fluidnc_module.md), [grblhal_module.md](grblhal_module.md) — schermate dei file | Sfoglia, avvia, elimina, rinomina i lavori | `/sd/` |
| [cnc_shared.md](cnc_shared.md) — Macro Manager | Conserva le definizioni delle macro | `/fs/` |
| Backend di log SD | Scrive le voci di log in un file su SD | `/sd/` |

---

## Documentazione correlata

- [Storage_&_Configuration.md](Storage_and_Configuration.md) — modulo principale: servizio di aggiornamento, file di configurazione, sensori
- [gcode_host.md](gcode_host.md) — host GCode: come ottiene l'accesso alla SD e trasmette in streaming i file di lavoro
- [cnc_gcode_host_flow.md](cnc_gcode_host_flow.md) — interazione con il watchdog durante i lavori in streaming in pausa
- [bsp_board_initialization.md](bsp_board_initialization.md) — assegnazioni dei pin SD per ogni scheda definite in `board_init.c`
- [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) — driver di bus SPI / SDIO di basso livello usati dal backend SD
- [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — `ESP3DSettings` NVS (conserva il divisore di velocità SPI); `ESP3DX::begin()` (chiama `flashFs.begin()`)
- [esp3d_log.md](esp3d_log.md) — backend di log SD che scrive tramite questo modulo


## Documenti di progettazione (repository)

- [ESP32_Flash_Conflict_Management](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md)
