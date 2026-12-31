---
title: "esp32s3_zx3d50ce02s_usrc_4832 — App di fabbrica: modulo Storage"
---

# esp32s3_zx3d50ce02s_usrc_4832 — App di fabbrica: modulo Storage

## Panoramica

Il sotto-modulo **Storage** dell'applicazione di fabbrica `esp32s3_zx3d50ce02s_usrc_4832` fornisce l'accesso alla scheda SD per il firmware di recovery. È implementato in un singolo file sorgente:

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/sdcard.c
```

Le sue due funzioni pubbliche — `sdcard_mount` e `sdcard_unmount` — sono l'unico punto di accesso tra l'applicazione di fabbrica e il filesystem FAT montato sulla scheda SD. Ogni operazione che legge dalla scheda SD o vi scrive (flash del firmware, flash delle risorse dell'interfaccia web, snapshot dello schermo, rilevamento dei file) passa attraverso questo modulo.

> **Contesto principale:** vedi [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) per l'applicazione di fabbrica completa e [esp32s3_zx3d50ce02s_usrc_4832_bsp](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) per la configurazione hardware della scheda.

---

## Posizionamento del modulo nell'applicazione di fabbrica

```mermaid
graph TD
    subgraph FactoryApp ["Applicazione di fabbrica - esp32s3_zx3d50ce02s_usrc_4832"]
        MAIN["main.c\n(app_main)"]
        DISPLAY["Schermo\ngfx.c / st7796_i80.c"]
        INPUT["Ingresso\npulsanti / encoder / touch / buzzer"]
        STORAGE["★ Archiviazione\nsdcard.c"]
        TOOLS["Strumenti di sviluppo\nflash_all.py / flash_factory.py"]
    end

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    MAIN --> DISPLAY
    MAIN --> INPUT

    STORAGE -->|"Percorso VFS /sdcard/"| ESPIDF["ESP-IDF\nesp_vfs_fat\nsdspi_host\nsdmmc_cmd"]
    ESPIDF --> SDCARD[("Scheda SD\n(SPI)")]
```

---

## Architettura

### Relazioni tra i componenti

```mermaid
graph LR
    subgraph sdcard_c ["sdcard.c"]
        MOUNT["sdcard_mount()"]
        UNMOUNT["sdcard_unmount()"]
        STATE_CARD["static sdmmc_card_t *card"]
        STATE_BUS["static bool spi_bus_inited"]
        MOUNT --> STATE_CARD
        MOUNT --> STATE_BUS
        UNMOUNT --> STATE_CARD
    end

    subgraph main_c ["main.c - chiamanti"]
        PROBE["probe_sd_files()"]
        ACTION_FW["action_sd_update()"]
        ACTION_RES["action_sd_update_res()"]
        SNAP["snapshot_take()"]
    end

    subgraph hw_config_h ["hw_config.h - costanti dei pin della scheda"]
        PINS["SD_MOSI / SD_MISO\nSD_CLK / SD_CS\nSD_SPI_HOST\nSD_FREQ_KHZ\nSD_MOUNT_POINT"]
    end

    PROBE --> MOUNT
    PROBE --> UNMOUNT
    ACTION_FW --> MOUNT
    ACTION_FW --> UNMOUNT
    ACTION_RES --> MOUNT
    ACTION_RES --> UNMOUNT
    SNAP --> MOUNT

    MOUNT -->|"letto in fase di compilazione"| PINS
```

### Dipendenze da ESP-IDF

| Componente ESP-IDF | Ruolo |
|---|---|
| `driver/spi_common.h` | `spi_bus_initialize()` — inizializza il bus SPI condiviso |
| `driver/sdspi_host.h` | `sdspi_device_config_t`, adattatore host SD-over-SPI |
| `esp_vfs_fat.h` | `esp_vfs_fat_sdspi_mount()` / `esp_vfs_fat_sdcard_unmount()` — integrazione VFS FAT |
| `sdmmc_cmd.h` | `sdmmc_card_t`, `sdmmc_card_print_info()` |
| `esp_log.h` | `ESP_LOGE` / `ESP_LOGW` per il logging a livello di errore sempre attivo |
| `factory_log.h` | `FACTORY_LOGD` — logging di debug protetto da `FACTORY_LOG_LEVEL` |

---

## API pubblica

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

Inizializza il bus SPI (solo alla prima chiamata) e monta la scheda SD come VFS FAT al percorso definito da `SD_MOUNT_POINT` (tipicamente `/sdcard`).

**Idempotente:** se il puntatore interno `card` non è NULL, la funzione restituisce immediatamente `ESP_OK` senza rimontare.

**Valore restituito:**
- `ESP_OK` — la scheda è montata; il percorso VFS è accessibile tramite le chiamate POSIX standard (`fopen`, `fread`, `fwrite`, `fclose`, `rename`, `remove`).
- Qualsiasi codice di errore `esp_err_t` — l'inizializzazione del bus SPI non è riuscita, oppure la scheda non era presente o non è stato possibile montarla.

**Comportamento alla prima chiamata:**
1. Costruisce un `spi_bus_config_t` a partire dalle costanti dei pin in `hw_config.h` e chiama `spi_bus_initialize()`.
2. Configura `sdspi_device_config_t` con `SD_CS` e `SD_SPI_HOST`.
3. Imposta `sdmmc_host_t.max_freq_khz = SD_FREQ_KHZ`.
4. Chiama `esp_vfs_fat_sdspi_mount()` con `format_if_mount_failed = false`.
5. Memorizza l'handle `sdmmc_card_t *` risultante.
6. Opionalmente stampa le informazioni sulla scheda su `stdout` quando `FACTORY_LOG_LEVEL` è impostato.

**Effetti collaterali:**
- Imposta il flag a livello di modulo `spi_bus_inited = true`.
- Popola il puntatore statico `card`.

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

Smonta il VFS FAT e azzera l'handle `sdmmc_card_t`.

**Nota:** Il bus SPI stesso è **intenzionalmente mantenuto inizializzato** nei cicli di smontaggio/remontaggio. Il periferico SPI è condiviso con, o si trova accanto al, driver del display TFT (`st7796_i80`); disinizializzare il bus potrebbe interferire con esso. Il bus viene riutilizzato in modo trasparente alla successiva chiamata di `sdcard_mount()`.

---

## Macchina a stati

```mermaid
stateDiagram-v2
    [*] --> Uninitialised : accensione\n(card=NULL, spi_bus_inited=false)

    Uninitialised --> BusReady : sdcard_mount()\nspi_bus_initialize() OK\nspi_bus_inited=true
    BusReady --> Mounted : esp_vfs_fat_sdspi_mount() OK\ncard != NULL
    Mounted --> Mounted : sdcard_mount() chiamato di nuovo\nreturn anticipato ESP_OK, nessuna azione
    Mounted --> BusReady : sdcard_unmount()\ncard=NULL, bus mantenuto attivo
    BusReady --> Mounted : sdcard_mount()\nsalta spi_bus_initialize()\ncard != NULL

    Uninitialised --> Uninitialised : sdcard_mount() fallisce\nerrore di init del bus
    BusReady --> BusReady : sdcard_mount() fallisce\nscheda assente o errore FS
```

---

## Flusso dei dati

### Flash del firmware / delle risorse tramite scheda SD

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORAGE as sdcard.c
    participant VFS as ESP-IDF VFS/FAT
    participant SD as Scheda SD (SPI)
    participant FLASH as Flash interna (OTA / partizione)

    MAIN->>STORAGE: sdcard_mount()
    STORAGE->>VFS: spi_bus_initialize() [solo prima chiamata]
    STORAGE->>VFS: esp_vfs_fat_sdspi_mount("/sdcard", ...)
    VFS->>SD: SPI - inizializzazione scheda + analisi FAT
    VFS-->>STORAGE: ESP_OK
    STORAGE-->>MAIN: ESP_OK

    MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
    loop Lettura di chunk da 1 KB
        MAIN->>VFS: fread(buf, 1, 1024, fw_file)
        VFS->>SD: Lettura SPI
        SD-->>VFS: dati
        VFS-->>MAIN: read_len byte
        MAIN->>FLASH: esp_ota_write(ota_handle, buf, read_len)
        MAIN->>MAIN: draw_progress(percent)
    end
    MAIN->>VFS: fclose(fw_file)
    MAIN->>VFS: rename("esp3dfw.bin", "esp3dfw.ok")

    MAIN->>STORAGE: sdcard_unmount()
    STORAGE->>VFS: esp_vfs_fat_sdcard_unmount("/sdcard", card)
    Note over STORAGE: Il bus SPI resta attivo (condiviso con il TFT)
    STORAGE-->>MAIN: void
    MAIN->>MAIN: esp_restart()
```

### Rilevamento dei file all'avvio

```mermaid
sequenceDiagram
    participant MAIN as main.c (probe_sd_files)
    participant STORAGE as sdcard.c
    participant VFS as VFS/FAT

    MAIN->>STORAGE: sdcard_mount()
    STORAGE-->>MAIN: ESP_OK o errore

    alt montaggio riuscito
        MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
        VFS-->>MAIN: FILE* o NULL
        Note over MAIN: sd_has_fw = (f != NULL)

        MAIN->>VFS: fopen("/sdcard/ui_resources.bin", "rb")
        VFS-->>MAIN: FILE* o NULL
        Note over MAIN: sd_has_res = (f != NULL)

        MAIN->>STORAGE: sdcard_unmount()
    end

    Note over MAIN: Elementi del menu colorati in base a sd_has_fw / sd_has_res
```

### Istantanea dello schermo su scheda SD (`ENABLE_SNAPSHOT` facoltativa)

```mermaid
sequenceDiagram
    participant MAIN as main.c (snapshot_take)
    participant STORAGE as sdcard.c
    participant GFX as gfx.c
    participant VFS as VFS/FAT

    MAIN->>STORAGE: sdcard_mount()
    STORAGE-->>MAIN: ESP_OK

    MAIN->>GFX: gfx_snapshot_begin("/sdcard/snapNNN.raw")
    GFX->>VFS: fopen(..., "wb")

    MAIN->>GFX: draw_menu() / draw_flashing_screen()
    Note over GFX: Ogni gfx_flush() scrive anche i pixel nel file .raw aperto

    MAIN->>GFX: gfx_snapshot_end()
    GFX->>VFS: fclose(raw_file)

    Note over MAIN: SD resta montata per lo snapshot successivo in questa sessione
```

---

## Configurazione hardware

Tutte le assegnazioni dei pin e i parametri del bus sono costanti specifiche della scheda risolte da `hw_config.h` al momento della compilazione. Nessun numero GPIO grezzo compare in `sdcard.c` stesso.

| Costante | Ruolo |
|---|---|
| `SD_MOSI` | GPIO — SPI MOSI verso la scheda SD |
| `SD_MISO` | GPIO — SPI MISO dalla scheda SD |
| `SD_CLK` | GPIO — clock SPI |
| `SD_CS` | GPIO — chip-select della scheda SD |
| `SD_SPI_HOST` | Indice del periferico SPI (`SPI2_HOST` o `SPI3_HOST`) |
| `SD_FREQ_KHZ` | Frequenza massima del clock SPI in kHz |
| `SD_MOUNT_POINT` | Stringa del percorso di mount del VFS, tipicamente `"/sdcard"` |

> Questa scheda pilota il pannello display ST7796 tramite un'interfaccia parallela **Intel 8080 (i80)** — non SPI. La scheda SD è l'unico dispositivo sul bus SPI. La guardia `spi_bus_inited` assicura che il bus venga inizializzato esattamente una volta.

---

## Nota sul design del bus SPI condiviso

`sdcard_unmount()` omette deliberatamente qualsiasi chiamata a `spi_bus_free()`:

```c
void sdcard_unmount(void)
{
    if (card) {
        esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card);
        card = NULL;
    }
    /* Keep SPI bus initialized - freeing it can interfere with TFT SPI.
     * The bus will be reused on next mount. */
    FACTORY_LOGD(TAG, "SD card unmounted");
}
```

Motivazione:
- `spi_bus_free()` è distruttivo su una periferica attiva che potrebbe essere in uso da parte di un altro driver.
- Mantenere il bus attivo è poco costoso anche senza un handle della scheda attivo.
- Al nuovo mount viene rilevato `spi_bus_inited = true` e `spi_bus_initialize()` viene saltato, riutilizzando senza costi la registrazione del bus esistente.

---

## Dettagli della configurazione del mount

```c
esp_vfs_fat_sdmmc_mount_config_t mount_config = {
    .format_if_mount_failed   = false,  // Never auto-format: protects the user's firmware binary
    .max_files                = 4,      // Small ceiling: only a few files opened at a time
    .allocation_unit_size     = 0,      // Use FAT default cluster size
    .disk_status_check_enable = true,   // Detect card removal between successive mounts
};
```

`format_if_mount_failed = false` è un requisito di sicurezza fondamentale: l'app di fabbrica non deve mai formattare una scheda SD che contiene il firmware dell'utente o le immagini delle risorse dell'interfaccia.

---

## Pattern di utilizzo nell'applicazione di fabbrica

Tutti i chiamanti seguono uno schema rigoroso **mount → operate → unmount**. Ogni chiamante deve chiamare `sdcard_unmount()` prima di tornare al menu principale.

### Pattern 1 — Verifica transiente (avvio e dopo un errore)

```c
static void probe_sd_files(void)
{
    sd_has_fw  = false;
    sd_has_res = false;
    if (sdcard_mount() != ESP_OK) { return; }
    FILE *f;
    f = fopen(FW_FILENAME,  "rb"); if (f) { sd_has_fw  = true; fclose(f); }
    f = fopen(RES_FILENAME, "rb"); if (f) { sd_has_res = true; fclose(f); }
    sdcard_unmount();
    // result drives menu item highlighting
}
```

### Pattern 2 — Operazione di flash (azione del menu avviata dall'utente)

```c
// action_sd_update() / action_sd_update_res()
if (sdcard_mount() != ESP_OK) {
    show_status("No SD card!", COLOR_RED);
    return;
}
// ... open file, validate size, flash 1 KB chunks, draw progress bar ...
fclose(fw_file);
sdcard_unmount();
if (ok) { esp_restart(); } else { probe_sd_files(); draw_menu(); }
```

### Pattern 3 — Istantanea dello schermo (`ENABLE_SNAPSHOT` opzionale)

```c
// snapshot_take() — triggered by BOOT button (GPIO0)
if (sdcard_mount() != ESP_OK) { return; }
// gfx_snapshot_begin() opens "/sdcard/snapNNN.raw"
// draw_menu() / draw_flashing_screen() writes pixels to both display and file
// gfx_snapshot_end() closes the raw file
// SD intentionally stays mounted for the next snapshot in the same session
```

> **Nota:** `snapshot_take()` è l'unico chiamante che **non** smonta immediatamente dopo ogni operazione. La scheda viene lasciata montata per evitare il costo aggiuntivo della rinegoziazione SPI tra istantanee consecutive all'interno della stessa sessione di avvio.

---

## Inventario dei file sulla scheda SD

| Nome file | Descrizione |
|---|---|
| `esp3dfw.bin` | Binario principale del firmware da flashare via OTA |
| `esp3dfw.ok` | Rinominato da `esp3dfw.bin` dopo un flash riuscito |
| `esp3dfw.bad` | Rinominato da `esp3dfw.bin` dopo un flash non riuscito |
| `ui_resources.bin` | Immagine della partizione delle risorse dell'interfaccia (icone, font, palette dei temi) |
| `ui_resources.ok` | Rinominato da `ui_resources.bin` dopo un flash riuscito |
| `ui_resources.bad` | Rinominato da `ui_resources.bin` dopo un flash non riuscito |
| `snapNNN.raw` | Catture dello schermo in formato grezzo (480×320, RGB565), numerate sequenzialmente |

La strategia di rinomina in caso di successo / in caso di errore consente all'operatore di distinguere un aggiornamento riuscito (`*.ok`) da un trasferimento corrotto (`*.bad`) al successivo controllo della scheda.

---

## Gestione degli errori

| Condizione di errore | Punto di rilevamento | Comportamento |
|---|---|---|
| Errore di inizializzazione del bus SPI | `sdcard_mount()` — `spi_bus_initialize()` restituisce un errore | `ESP_LOGE`, restituisce il codice di errore; il chiamante mostra lo stato rosso sul display |
| Scheda non presente / errore di mount | `sdcard_mount()` — `esp_vfs_fat_sdspi_mount()` restituisce un errore | `ESP_LOGW`, restituisce il codice di errore; i chiamanti vincolano tutte le operazioni di I/O sui file al valore restituito |
| Già montata (`card != NULL`) | `sdcard_mount()` — guardia iniziale | Restituzione silenziosa di `ESP_OK` — completamente idempotente |
| File non trovato dopo un mount riuscito | Il chiamante — `fopen()` restituisce `NULL` | `sdcard_unmount()` e poi messaggio di stato rosso sul display |
| Dimensione del file non valida o superiore alla partizione | Il chiamante — controllo dell'intervallo prima dell'inizio della scrittura | `sdcard_unmount()` e poi messaggio di stato rosso; la scrittura non parte mai |
| Errore di lettura a metà del flash | Il chiamante — `fread()` restituisce 0 | `ok = false`; OTA annullata; binario rinominato in `*.bad`; `esp_restart()` saltato |

---

## Relazione con gli altri moduli di archiviazione delle schede

Tutte le schede di questo repository condividono la stessa interfaccia a due funzioni `sdcard_mount` / `sdcard_unmount`. L'unica variazione tra le schede è l'assegnazione dei pin hardware risolta dal file `hw_config.h` di ciascuna scheda. Moduli di archiviazione funzionalmente equivalenti esistono per:

| Scheda | Documentazione |
|---|---|
| pibot_pendant_v1_0 | [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md) |
| esp32s3_8048s070c | [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) |
| esp32s3_bzm_tft35_gt911 | [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md) |
| esp32s3_hmi43v3 | [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) |

Per il sottosistema della scheda SD del firmware di produzione (a differenza di questo modulo usato in fase di fabbrica), consulta la sezione [Archiviazione e configurazione](Storage_and_Configuration.md) e `main/modules/filesystem/esp3d_sd.h`.
