---
title: "Modulo di logging Factory"
---

# Modulo di logging Factory

Il modulo `factory_logging` fornisce un gate di log di debug minimale e autonomo per l'applicazione Factory. Definisce una macro di logging con abilitazione a tempo di compilazione (`FACTORY_LOGD`) e un helper di runtime (`factory_log_silence_sd_stack`) che sopprime l'output verboso del driver SD/FAT. Insieme, queste due primitive mantengono pulito l'output UART in produzione, consentendo comunque un output di debug mirato durante lo sviluppo — senza alcuna dipendenza dall'infrastruttura `esp3d_log` del firmware principale.

---

## Panoramica dell'architettura

```mermaid
graph TD
    A["Factory/CMakeLists.txt<br/>ENABLE_FACTORY_DEBUG_LOG"] -->|definisce| B["FACTORY_LOG_LEVEL<br/>0 o 1"]

    B -->|"0 - predefinito per la produzione"| C["FACTORY_LOGD<br/>→ nessuna operazione do{}while(0)"]
    B -->|"1 - build di debug"| D["FACTORY_LOGD<br/>→ ESP_LOGI"]

    E["sdkconfig.prod_log<br/>overlay in fase di build"] -->|"tetto ai log più restrittivo<br/>prima di app_main"| F["log di avvio di ESP-IDF<br/>silenziati in modo statico"]

    D -->|"aumenta il tetto di sdkconfig a INFO"| G["lo stack SD diventa<br/>dettagliato a runtime"]
    G -->|correzione runtime| H["factory_log_silence_sd_stack()"]
    H -->|"esp_log_level_set(NONE)"| I["sdmmc / vfs_fat_sdmmc<br/>sdmmc_periph / sdmmc_req<br/>sdmmc_common / fatfs<br/>sdspi / sd_diskio"]

    J["app_main()"] -->|"chiamata una volta all'avvio"| H
    J -->|"usato ovunque"| MACRO["FACTORY_LOGD"]
    J -->|"sempre attivo"| K["ESP_LOGW / ESP_LOGE<br/>avvisi ed errori"]
```

Il modulo è intenzionalmente un **design a singolo header**: ogni scheda copia `factory_log.h` nella propria directory `Factory/main/`. Non esiste alcuna dipendenza da componenti condivisi — l'app factory è un progetto ESP-IDF autonomo, completamente isolato dall'albero dei componenti del firmware principale.

---

## Contesto del modulo

Il modulo `factory_logging` è un sotto-modulo dell'[Applicazione Factory e bootloader](factory_app.md). È utilizzato esclusivamente all'interno dell'app factory e **non ha alcuna dipendenza dal sistema `esp3d_log` del firmware principale** (documentato in `docs/guides/esp3d_log_guide.md`).

```mermaid
graph LR
    subgraph Factory_Application["Applicazione di fabbrica"]
        FL["factory_logging<br/>factory_log.h"]
        CORE["factory_core<br/>main.c"]
        GFX["factory_graphics<br/>gfx.c"]
        SD["factory_sdcard<br/>sdcard.c"]
        BTN["factory_buttons<br/>buttons.c"]
        BUZ["factory_buzzer<br/>buzzer.c"]
        ENC["factory_encoder<br/>encoder.c"]
        FL --> CORE
        FL --> GFX
        FL --> SD
        FL --> BTN
        FL --> BUZ
        FL --> ENC
    end

    subgraph Build_System["Sistema di build"]
        CMAKE["Factory/CMakeLists.txt"]
        SDKCFG["sdkconfig.prod_log"]
        CMAKE -->|"ENABLE_FACTORY_DEBUG_LOG"| FL
        SDKCFG -->|"override statico del limite di log"| FL
    end

    subgraph ESP_IDF["ESP-IDF Runtime"]
        ESPLOG["esp_log.h<br/>ESP_LOGI / esp_log_level_set"]
        FL -->|incapsula| ESPLOG
    end
```

---

## Struttura dei file

L'header è replicato per scheda nella directory `Factory/main/` di ciascuna scheda. Tutte le copie sono **identiche** — il file non è condiviso tramite un componente CMake, per mantenere ogni progetto factory autonomo e compilabile in modo indipendente.

| Scheda | Percorso |
|---|---|
| esp32\_3248s035c | `boards/esp32_3248s035c/Factory/main/factory_log.h` |
| esp32\_3248s035r | `boards/esp32_3248s035r/Factory/main/factory_log.h` |
| esp32s3\_4827s043c | `boards/esp32s3_4827s043c/Factory/main/factory_log.h` |
| esp32s3\_8048\_touch\_lcd\_7 | `boards/esp32s3_8048_touch_lcd_7/Factory/main/factory_log.h` |
| esp32s3\_8048s043c | `boards/esp32s3_8048s043c/Factory/main/factory_log.h` |
| esp32s3\_8048s050c | `boards/esp32s3_8048s050c/Factory/main/factory_log.h` |
| esp32s3\_8048s070c | `boards/esp32s3_8048s070c/Factory/main/factory_log.h` |
| esp32s3\_bzm\_tft35\_gt911 | `boards/esp32s3_bzm_tft35_gt911/Factory/main/factory_log.h` |
| esp32s3\_hmi43v3 | `boards/esp32s3_hmi43v3/Factory/main/factory_log.h` |
| esp32s3\_zx3d50ce02s\_usrc\_4832 | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/factory_log.h` |
| pibot\_pendant\_v1\_0 | `boards/pibot_pendant_v1_0/Factory/main/factory_log.h` |

---

## Riferimento API

### Costante a tempo di compilazione:`FACTORY_LOG_LEVEL`

```c
#ifndef FACTORY_LOG_LEVEL
#define FACTORY_LOG_LEVEL 0
#endif
```

| Attributo | Valore |
|---|---|
| **Predefinito** | `0` — modalità di produzione; tutte le chiamate `FACTORY_LOGD` diventano no-op |
| **Impostata da** | opzione `ENABLE_FACTORY_DEBUG_LOG` in `Factory/CMakeLists.txt` |
| **Ambito** | Indipendente dal `CONFIG_LOG_DEFAULT_LEVEL` globale in sdkconfig |

> ⚠️ Questa costante controlla **solo** le chiamate `FACTORY_LOGD`. `ESP_LOGW` ed `ESP_LOGE` sono sempre attivi indipendentemente da questo valore.

---

### Macro: `FACTORY_LOGD`

```c
// When FACTORY_LOG_LEVEL = 1 (debug build):
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)

// When FACTORY_LOG_LEVEL = 0 (production build):
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
```

**Parametri**

| Parametro | Tipo | Descrizione |
|---|---|---|
| `tag` | `const char *` | Stringa del tag di log ESP-IDF (ad es. `"factory_sdcard"`) |
| `fmt` | `const char *` | Stringa di formato in stile `printf` |
| `...` | variadico | Argomenti di formato |

**Comportamento**

| Modalità | Espansione | Costo a runtime |
|---|---|---|
| Produzione (`FACTORY_LOG_LEVEL=0`) | `do {} while (0)` — istruzione nulla | Nullo — eliminato dal compilatore |
| Debug (`FACTORY_LOG_LEVEL=1`) | `ESP_LOGI(tag, fmt, ...)` | Percorso di log ESP-IDF normale |

**Esempio di utilizzo**

```c
#include "factory_log.h"

static const char *TAG = "factory_sdcard";

esp_err_t sdcard_mount(void) {
    FACTORY_LOGD(TAG, "Mounting SD card...");
    // ... mount logic ...
    FACTORY_LOGD(TAG, "SD card mounted at /sdcard");
    return ESP_OK;
}
```

---

### Funzione: `factory_log_silence_sd_stack`

```c
static inline void factory_log_silence_sd_stack(void);
```

Sopprime l'output dettagliato a runtime del sottosistema driver SD/FAT di ESP-IDF impostando ogni tag di driver pertinente a `ESP_LOG_NONE` tramite `esp_log_level_set()`.

**Tag silenziati**

| Tag | Componente driver |
|---|---|
| `sdmmc` | driver core SD/MMC |
| `vfs_fat_sdmmc` | livello VFS su FAT su SD |
| `sdmmc_periph` | HAL periferica SD |
| `sdmmc_req` | coda di richieste SD |
| `sdmmc_common` | utilità comuni SD |
| `fatfs` | file system FatFS |
| `sdspi` | driver SD su SPI |
| `sd_diskio` | livello I/O disco SD |

**Punto di chiamata**: viene chiamato una volta all'inizio di `app_main()`, prima della prima chiamata a `sdcard_mount()`.

```c
void app_main(void) {
    factory_log_silence_sd_stack();  // suppress SD stack chatter first
    // ...
    sdcard_mount();
}
```

> **Perché è necessario nelle build di debug**: quando `FACTORY_LOG_LEVEL=1`, la build usa il `sdkconfig` base che alza il limite globale dei log a `INFO`. Questo fa sì che lo stack dei driver SD/FAT emetta i propri messaggi di avanzamento interni — non correlati alla logica di fabbrica — rendendo difficile la lettura dell'output UART. `factory_log_silence_sd_stack()` silenzia di nuovo quei tag specifici a runtime, dopo l'inizializzazione.

---

## Strategia di silenziamento a due livelli

Il modulo usa due meccanismi complementari per controllare l'output dei log, ciascuno rivolto a una fase diversa dell'avvio:

```mermaid
sequenceDiagram
    participant BUILD as Sistema di build
    participant BOOT  as Boot di ESP-IDF (prima di app_main)
    participant APP   as app_main()
    participant UART  as Uscita UART

    BUILD->>BUILD: Applica l'overlay sdkconfig.prod_log<br/>(solo quando ENABLE_FACTORY_DEBUG_LOG=OFF)
    Note over BUILD: Silenzia spi_flash, esp_partition,<br/>banner di avvio fatfs/sdmmc, log di avvio
    BOOT->>UART: Log di avvio interni di ESP-IDF<br/>(filtrati dal limite di sdkconfig)
    APP->>APP: factory_log_silence_sd_stack()
    Note over APP: esp_log_level_set(NONE) dinamico<br/>per tutti gli 8 tag dei driver SD/FAT
    APP->>UART: FACTORY_LOGD → ESP_LOGI<br/>(solo quando FACTORY_LOG_LEVEL=1)
    APP->>UART: ESP_LOGW / ESP_LOGE<br/>(sempre attivi, in entrambe le modalità)
```

| Livello | Meccanismo | Fase | Controlla |
|---|---|---|---|
| **Statico** | overlay di build `sdkconfig.prod_log` | Prima di `app_main()` | banner di avvio di ESP-IDF, `spi_flash`, `esp_partition`, log di avvio iniziale di FAT/SD |
| **Dinamico** | `factory_log_silence_sd_stack()` | Dentro `app_main()` | rumore a runtime dei driver SD/FAT in tutti gli 8 tag dei driver |

---

## Configurazione della build

### Abilitare il logging di debug

Il file `Factory/CMakeLists.txt` di ogni scheda espone un'opzione che controlla il logging. Quando è abilitata:
1. Definisce `FACTORY_LOG_LEVEL=1`, così che `FACTORY_LOGD` si espanda in `ESP_LOGI`
2. Seleziona il `sdkconfig` base (tetto INFO) invece dell'overlay `sdkconfig.prod_log`

```cmake
option(ENABLE_FACTORY_DEBUG_LOG "Enable factory debug logging" OFF)

if(ENABLE_FACTORY_DEBUG_LOG)
    add_compile_definitions(FACTORY_LOG_LEVEL=1)
    # Build uses base sdkconfig (INFO-level ceiling)
else()
    # Build applies sdkconfig.prod_log overlay (strict / silent)
endif()
```

Per compilare con il logging di debug abilitato:

```bash
idf.py -DENABLE_FACTORY_DEBUG_LOG=ON build
```

### Matrice dei livelli di log

| Modalità di build | `FACTORY_LOG_LEVEL` | Output `FACTORY_LOGD` | sdkconfig usato | Stack SD a runtime |
|---|---|---|---|---|
| **Produzione** | `0` | Nessuno (no-op) | `sdkconfig.prod_log` (tetto rigido) | Disattivato a livello di build |
| **Debug** | `1` | `ESP_LOGI(...)` | `sdkconfig` base (tetto INFO) | Disattivato a runtime tramite `factory_log_silence_sd_stack()` |

---

## Flusso dei dati

```mermaid
flowchart TD
    A["Chiamate dello sviluppatore<br/>FACTORY_LOGD(TAG, msg)"] --> B{"FACTORY_LOG_LEVEL?"}
    B -->|"0 - produzione"| C["Macro → do{}while(0)<br/>Zero overhead, nessun output"]
    B -->|"1 - debug"| D["Macro → ESP_LOGI(TAG, msg)"]
    D --> E{"Livello di log ESP-IDF<br/>per questo TAG?"}
    E -->|"> ESP_LOG_NONE"| F["Messaggio inviato<br/>alla UART"]
    E -->|"== ESP_LOG_NONE<br/>(impostata da factory_log_silence_sd_stack)"| G["Messaggio soppresso"]

    H["Chiamate ESP_LOGW / ESP_LOGE"] --> I["Emesso sempre<br/>indipendentemente da FACTORY_LOG_LEVEL"]
```

---

## Relazione con il logging del firmware principale

Il sistema di logging dell'app factory è **completamente separato** dall'infrastruttura `esp3d_log` del firmware principale. Condividono solo il livello sottostante `esp_log.h` di ESP-IDF.

| Aspetto | App factory (`factory_log.h`) | Firmware principale (`esp3d_log`) |
|---|---|---|
| Macro principale | `FACTORY_LOGD` | `esp3d_log` / `esp3d_log_d` |
| Backend | `ESP_LOGI` — chiamata diretta a ESP-IDF | Collegabile: seriale, SD, telnet, WebSocket, UART2 |
| Hook a runtime | Nessuno | `esp3d_log_register_hook` |
| Controllo della verbosità | A tempo di compilazione (`FACTORY_LOG_LEVEL`) | A due livelli: `esp3d_log` (sempre) / `esp3d_log_d` (solo debug) |
| Ambito | Solo l'app standalone factory | L'intero stack del firmware principale |
| Condivide codice con il firmware principale | No | Sì — `components/esp3d_log/` |

Per i dettagli sul logging del firmware principale, vedi `docs/guides/esp3d_log_guide.md`.

---

## Dipendenze

```mermaid
graph LR
    FL["factory_log.h<br/>factory_logging"] -->|include| ESPLOG["esp_log.h<br/>integrato in ESP-IDF"]
    FL -.->|utilizzato da| CORE["factory_core<br/>main.c"]
    FL -.->|utilizzato da| GFX["factory_graphics<br/>gfx.c"]
    FL -.->|utilizzato da| SD["factory_sdcard<br/>sdcard.c"]
    FL -.->|utilizzato da| BTN["factory_buttons<br/>buttons.c"]
    FL -.->|utilizzato da| BUZ["factory_buzzer<br/>buzzer.c"]
    FL -.->|utilizzato da| ENC["factory_encoder<br/>encoder.c"]
```

**Dipendenze esterne**: solo `esp_log.h` di ESP-IDF.  
**Dipendenze interne**: nessuna — nessuna dipendenza a tempo di link da alcun componente del firmware principale.

---

## Note di progettazione

- **Solo header**: l'intero modulo è un singolo header con `#pragma once`, senza file `.c` e senza registrazione come componente CMake. Il costo di inclusione è nullo.
- **Costo nullo in produzione**: `FACTORY_LOGD` si espande in `do {} while (0)`. Tutti i compiler con ottimizzazione la eliminano completamente: nessuna istruzione e nessun letterale di stringa emesso nel binario di produzione.
- **Nessuna tabella di stringhe in produzione**: poiché `FACTORY_LOGD` è un'operazione nulla quando `FACTORY_LOG_LEVEL=0`, i letterali di stringa `tag` e `fmt` non vengono mai emessi nell'immagine flash di produzione.
- **Avvisi ed errori sempre attivi**: `ESP_LOGW` ed `ESP_LOGE` sono usati direttamente: ignorano `FACTORY_LOGD` e non sono mai soggetti a condizioni di attivazione. I problemi critici restano visibili sia nelle build di produzione sia in quelle di debug.
- **La duplicazione per scheda è intenzionale**: l'header è duplicato invece di essere collocato in un componente condiviso. La directory `Factory/` di ogni scheda è un progetto ESP-IDF indipendente; un componente condiviso richiederebbe un registro comune o un collegamento `EXTRA_COMPONENT_DIRS` che contraddice il modello di isolamento dell'app factory.
- **Funzione `static inline`**: `factory_log_silence_sd_stack()` è dichiarata `static inline` per evitare errori di link da simboli duplicati quando l'header è incluso in più unità di traduzione all'interno della stessa build factory.

## Documentazione correlata

- [Applicazione factory e bootloader](factory_app.md) — Modulo principale; contiene il punto di ingresso dell'app factory (`app_main`) e tutti i sottomoduli factory
- [Scheda SD factory](factory_sdcard.md) — Il modulo della scheda SD il cui output dettagliato del driver viene soppresso da `factory_log_silence_sd_stack()`
- `docs/guides/esp3d_log_guide.md` — Sistema di logging principale del firmware (macro `esp3d_log`, backend, hook API); distinto da questo modulo
- `docs/Factory/` — Documentazione panoramica dell'app factory e del bootloader personalizzato
