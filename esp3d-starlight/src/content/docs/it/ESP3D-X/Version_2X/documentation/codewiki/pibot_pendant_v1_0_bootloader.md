---
title: "PiBot Pendant v1.0 — Bootloader personalizzato"
---

# PiBot Pendant v1.0 — Bootloader personalizzato

## Panoramica

Il modulo `pibot_pendant_v1_0_bootloader` implementa **hook personalizzati del bootloader ESP-IDF** per l'hardware PiBot CNC Pendant v1.0. La sua unica responsabilità è consentire un **ripristino di fabbrica attivato dall'hardware** senza alcun PC host o connessione seriale.

Quando il dispositivo si accende con **BTN3 (GPIO17) tenuto premuto**, il bootloader intercetta la sequenza di avvio, salva un backup dei dati di routing OTA correnti in un settore flash riservato, cancella i dati OTA attivi in modo che il bootloader ESP-IDF selezioni la partizione di fabbrica al riavvio successivo, quindi esegue un reset software. Dopo che l'utente rilascia il pulsante, il dispositivo si avvia direttamente nell'[app di fabbrica](pibot_pendant_v1_0_factory_app.md), che ripristina i dati di routing OTA dal backup: così un successivo ciclo di spegnimento e accensione ritorna alla partizione OTA che era in esecuzione prima del ripristino.

Questo modulo opera **prima dell'avvio di FreeRTOS** e quindi utilizza solo primitive di livello ROM (`esp_rom_*`, `gpio_ll_*`). Nessun driver IDF, nessun LVGL, nessun heap.

---

## Struttura del codice sorgente del modulo

```
boards/pibot_pendant_v1_0/Factory/
├── bootloader_components/
│   └── custom_bootloader/
│       └── hooks.c          ← ESP-IDF v5 component integration path
└── custom_bootloader/
    └── hooks.c              ← Legacy integration path (identical logic)
```

Entrambi i file implementano esattamente la stessa logica. Il percorso **`bootloader_components/`** è l'attuale metodo di integrazione consigliato per ESP-IDF 5.x (posizionato accanto al progetto principale come componente). Il percorso **`custom_bootloader/`** è il metodo precedente. Entrambi sono mantenuti per supportare diverse configurazioni di build.

---

## Architettura

### Posizione nella sequenza di avvio

```
Power-on / Reset
      │
      ▼
ESP32 ROM Bootloader
      │
      ▼
Custom Bootloader binary @ 0x1000
      ├── bootloader_before_init()   [reserved / no-op]
      │
      ├── IDF Bootloader Init (flash, clock, etc.)
      │
      └── bootloader_after_init()    ← custom hook fires here
            │
            ├── BTN3 not held ──► IDF Partition Selection via otadata
            │                           │
            │                           ├── otadata valid ──► OTA App Partition (main firmware)
            │                           └── otadata erased ──► Factory Partition
            │
            └── BTN3 held ──► Recovery Sequence
                                    │
                                    └── Software Reset ──► (loop back to bootloader)
                                                                 │
                                                                 └── Factory Partition
                                                                       │
                                                                       └── Factory App restores otadata backup
```

### Relazioni tra i componenti

```
┌─────────────────────────────────────────────────────────┐
│              Bootloader Space (before FreeRTOS)         │
│                                                         │
│  hooks.c                                                │
│  bootloader_after_init()                                │
│       │                                                 │
│       ├── is_button_pressed()  ← GPIO17 (BTN3)         │
│       ├── buzzer_tone / beep_* ← GPIO26 (Buzzer)       │
│       └── backup_and_erase_otadata()                    │
│                 │                                       │
└─────────────────┼───────────────────────────────────────┘
                  │  ROM SPI flash ops
                  ▼
┌──────────────────────────────────────────────────┐
│                SPI Flash Layout                  │
│                                                  │
│  otadata       @ 0x10000  (2 × 4 KB sectors)    │
│  Backup sector @ 0xB000   (4 KB — copy + magic) │
│  Partition table @ 0xC000                        │
└──────────────────────┬───────────────────────────┘
                       │
                       ▼  (after reset → factory boots)
┌──────────────────────────────────────────────────┐
│            Factory App (app_main)                │
│  restore_otadata_from_backup()                   │
│    reads magic from 0xB000                       │
│    restores otadata @ 0x10000                    │
│    erases backup sector                          │
└──────────────────────────────────────────────────┘
```

---

## Layout della memoria flash

Il bootloader e il suo settore di backup devono essere posizionati con attenzione per evitare sovrapposizioni con la tabella delle partizioni o con qualsiasi partizione di dati. I vincoli sono documentati inline in `hooks.c` e riassunti di seguito.

```
Address         Contents
────────────────────────────────────────────────────────────
0x1000          Bootloader start
0x1000–0x5980   Bootloader binary (~18 KB, 0x4980 bytes)
0x6000–0xAFFF   Free gap (no content, all 0xFF)
0xB000          ◄── OTA data BACKUP sector (4 KB)
                    [0x000] otadata entry 1 copy  (32 B)
                    [0x020] otadata entry 2 copy  (32 B)
                    [0x040] magic 0xAA55AA55      ( 4 B)
                    [0x044–0xFFF] 0xFF (erased)
0xC000          Partition table
0xD000          NVS (first data partition)
  ...
0x10000         otadata  (2 × 4 KB = 8 KB, 2 sectors)
0x12000         factory partition
  ...           OTA_0 / OTA_1 partitions
```

### Vincoli del settore di backup

| Vincolo | Valore / Motivo |
|---|---|
| **Indirizzo minimo** | `≥ 0x6000` — deve essere dopo la fine del binario del bootloader (~0x5980) |
| **Indirizzo massimo** | `≤ 0xB000` — deve essere prima della tabella delle partizioni a 0xC000 (backup + 4 KB ≤ 0xC000) |
| **Allineamento** | Deve essere allineato a 4 KB (confine del settore flash) |
| **Fuori dalle partizioni** | `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` di ESP-IDF (predefinito) interrompe le scritture verso gli indirizzi delle partizioni note. 0xB000 è prima di NVS a 0xD000, quindi è sicuro. |
| **Offset scelto** | **0xB000** (soddisfa tutti i vincoli per il layout pibot_pendant_v1_0 da 8 MB) |

> ⚠️ **Avviso per il porting**: quando adatti il progetto a una scheda diversa, ricalcola `OTADATA_BACKUP_OFFSET` usando la dimensione effettiva del binario del bootloader e `CONFIG_PARTITION_TABLE_OFFSET`. **Lo stesso valore deve essere definito in modo identico** sia in `hooks.c` (bootloader) sia in `main.c` (app di fabbrica).

> ⚠️ **Requisito di configurazione dell'SDK**: sdkconfig dell'app di fabbrica **deve** impostare `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` in modo che `esp_flash_erase_region()` possa cancellare il settore di backup (che si trova sotto la prima partizione). Vedi `sdkconfig.8mb` e `docs/Factory/factory_app_technical_doc.md`.

---

## Sequenza di recupero (flusso dettagliato)

```
[Power-on, BTN3 held]

bootloader_after_init()
  │
  ├── Configure GPIO26 output (buzzer)
  ├── Configure GPIO17 input + pull-up (BTN3)
  ├── wait 100 ms  (pull-up stabilise)
  │
  ├── is_button_pressed(GPIO17)?  ← 5 samples over 25 ms, need ≥ 3 LOW
  │       │
  │       └── NO → return   (normal boot, nothing modified)
  │
  ├── beep_short()           2700 Hz, 100 ms
  │
  ├── Poll every 10 ms, max 5 s:
  │       is_button_pressed(GPIO17)?
  │           YES → keep waiting
  │           NO  → proceed
  │
  ├── Held > 5 s? → HOOK_LOGW, return  (abort, normal boot)
  │
  ├── wait 100 ms
  │
  ├── backup_and_erase_otadata()
  │       ├── Read otadata sector 1 @ 0x10000  (32 B)
  │       ├── Read otadata sector 2 @ 0x11000  (32 B)
  │       ├── Erase backup sector   @ 0xB000
  │       ├── Write backup sector   @ 0xB000   (entry1 + entry2 + magic)
  │       ├── Erase otadata sector 1 @ 0x10000
  │       └── Erase otadata sector 2 @ 0x11000
  │
  ├── beep_confirm()          2700 Hz 150 ms + 100 ms silence + 3200 Hz 150 ms
  ├── wait 200 ms
  └── esp_rom_software_reset_system()

[Second boot — otadata all 0xFF]

bootloader selects factory partition
  │
  └── Factory App (app_main)
        ├── Read magic @ 0xB040 → 0xAA55AA55 (valid backup)
        ├── Restore otadata entry1 → 0x10000
        ├── Restore otadata entry2 → 0x11000
        └── Erase backup sector @ 0xB000  (invalidate)

[Normal factory UI — user can power off safely]
[Next power cycle → OTA partition restored]
```

---

## Riferimento API

Tutte le funzioni sono `static` (private del modulo) tranne i tre punti di ingresso degli hook ESP-IDF. Non viene pubblicato alcun file di intestazione; gli hook vengono chiamati dal framework del bootloader IDF per convenzione di nome.

### Punti di ingresso degli hook del bootloader

#### `void bootloader_hooks_include(void)`

**Scopo**: simbolo visibile al linker richiesto dal meccanismo di hook del bootloader personalizzato di ESP-IDF. Chiamare questa funzione forza il linker a includere il file oggetto degli hook. Non contiene logica.

---

#### `void bootloader_before_init(void)`

**Scopo**: chiamata dal framework del bootloader IDF **prima** di qualsiasi inizializzazione hardware. Attualmente riservata a uso futuro (corpo vuoto).

**Tempistica**: prima dell'inizializzazione di clock, flash o GPIO.

---

#### `void bootloader_after_init(void)`

**Scopo**: punto di ingresso principale degli hook. Chiamata **dopo** che il bootloader IDF ha completato la propria inizializzazione hardware. Implementa la logica completa di innesco del recupero.

**Sequenza**:
1. Abilita GPIO26 come uscita (buzzer).
2. Abilita GPIO17 come ingresso con pull-up (BTN3).
3. Attende 100 ms affinché il pull-up si stabilizzi.
4. Campiona GPIO17; se non premuto → esce immediatamente (boot normale).
5. Se premuto → `beep_short()`, attende il rilascio (max 5 s).
6. Se tenuto premuto > 5 s → `HOOK_LOGW`, abort → esce (boot normale).
7. `backup_and_erase_otadata()` → `beep_confirm()` → reset software.

**Vincoli**: non deve usare alcuna API driver IDF, FreeRTOS, allocazione heap o LVGL. Usa solo le primitive `esp_rom_*` e `gpio_ll_*`.

---

### Funzioni interne

#### `static bool is_button_pressed(gpio_num_t pin)`

**Scopo**: lettura del pulsante con debounce. Campiona il GPIO 5 volte in 25 ms e restituisce `true` se ≥ 3 campioni leggono LOW (pulsanti attivi a livello basso, pull-up abilitato).

| Parametro | Descrizione |
|---|---|
| `pin` | Numero GPIO da campionare |

**Restituisce**: `true` se il pulsante è considerato premuto (voto a maggioranza).

**Perché il debounce a livello ROM**: nella fase del bootloader non è disponibile alcun interrupt o filtro hardware. Il voto a maggioranza su 5 campioni in 25 ms elimina il rimbalzo dei contatti e i glitch brevi senza richiedere un periferico timer.

---

#### `static void backup_and_erase_otadata(void)`

**Scopo**: legge entrambi i settori otadata dalla flash, li scrive insieme a un marcatore magico nel settore di backup in `OTADATA_BACKUP_OFFSET`, quindi cancella i settori otadata attivi. Dopo il ritorno di questa funzione, il bootloader IDF (al successivo reset) troverà l'otadata vuoto e tornerà alla partizione di fabbrica.

**Operazioni di flash** (tutte tramite `esp_rom_spiflash_*`):

| Passaggio | Operazione | Indirizzo |
|---|---|---|
| 1 | Lettura voce otadata 1 (32 B) | `0x10000` |
| 2 | Lettura voce otadata 2 (32 B) | `0x11000` |
| 3 | Cancellazione settore di backup (4 KB) | `0xB000` |
| 4 | Scrittura settore di backup (entry1 + entry2 + magic) | `0xB000` |
| 5 | Cancellazione settore otadata 1 (4 KB) | `0x10000` |
| 6 | Cancellazione settore otadata 2 (4 KB) | `0x11000` |

**Gestione degli errori**: qualsiasi errore SPI della ROM attiva `beep_error()` (400 Hz, 500 ms) e un ritorno anticipato. La funzione **non** esegue il reset; la sequenza di recupero del chiamante viene interrotta e prosegue un boot normale.

**Struttura del settore di backup** (all'interno di un singolo settore da 4 KB a 0xB000):

```
Offset  Size  Content
0x000   32 B  otadata entry 1 copy
0x020   32 B  otadata entry 2 copy
0x040    4 B  magic marker: 0xAA55AA55
0x044  rest   0xFF (erased flash)
```

#### `static void buzzer_tone(uint32_t frequency, uint32_t duration_ms)`

**Scopo**: driver del buzzer a onda quadra realizzato via bit-banging. Alterna GPIO26 alla frequenza richiesta per la durata richiesta, usando cicli di busy-wait con `esp_rom_delay_us`.

| Parametro | Descrizione |
|---|---|
| `frequency` | Frequenza del tono in Hz |
| `duration_ms` | Durata del tono in millisecondi |

**Perché bit-bang**: le periferiche LEDC e RMT non sono ancora inizializzate nella fase di bootloader. `esp_rom_delay_us` è la sola primitiva di timing disponibile.

---

#### `static void beep_short(void)`

Riproduce un breve tono di conferma: **2700 Hz per 100 ms**. Viene emesso immediatamente quando BTN3 viene rilevato come premuto, fornendo un feedback audio che la modalità di recupero è stata attivata.

#### `static void beep_confirm(void)`

Riproduce una conferma a due toni: **2700 Hz per 150 ms**, 100 ms di silenzio, **3200 Hz per 150 ms**. Riprodotto quando `backup_and_erase_otadata()` va a buon fine, subito prima del reset software.

---

#### `static void beep_error(void)` *(interna)*

Riproduce un tono di errore basso: **400 Hz per 500 ms**. Riprodotto in caso di qualsiasi errore di lettura/scrittura della flash all'interno di `backup_and_erase_otadata()`.

---

## Assegnazione dei pin hardware

| Segnale | GPIO | Direzione | Note |
|---|---|---|---|
| Buzzer | GPIO26 | Output | Onda quadra generata bit-banging |
| BTN3 | GPIO17 | Input | Attivo a livello basso, pull-up interno abilitato |
| BTN1 | GPIO4 | — | **Non usato all'avvio** — GPIO4 è un pin di strapping su ESP32; usarlo nella fase del bootloader rischia di modificare la modalità di avvio |
| BTN2 | GPIO16 | — | Non usato dal bootloader |

---

## Log

Il bootloader viene eseguito prima che il sistema di log standard di ESP-IDF sia disponibile. Le macro `ESP_LOG*` vengono rimosse da `CONFIG_BOOTLOADER_LOG_LEVEL_NONE`. Questo modulo definisce i propri wrapper sottili attorno a `esp_rom_printf`:

| Macro | Sempre stampate | Controllate da `FACTORY_LOG_LEVEL` |
|---|---|---|
| `HOOK_LOGE` | ✅ Errori | — |
| `HOOK_LOGW` | ✅ Avvisi | — |
| `HOOK_LOGI` | — | ✅ impostato tramite `ENABLE_FACTORY_DEBUG_LOG` in CMakeLists.txt |

`FACTORY_LOG_LEVEL` ha come valore predefinito `0` (log informativi soppressi). Abilita l'output di debug impostando `ENABLE_FACTORY_DEBUG_LOG=1` nel `CMakeLists.txt` della scheda.

---

## Costanti principali

| Costante | Valore | Descrizione |
|---|---|---|
| `FLASH_SECTOR_SIZE` | `0x1000` | 4 KB — definita localmente; non disponibile nel contesto del bootloader |
| `BUZZER_PIN` | `GPIO_NUM_26` | Output del buzzer |
| `BUTTON_3_PIN` | `GPIO_NUM_17` | Pulsante di innesco del recupero |
| `OTADATA_OFFSET` | `0x10000` | Inizio dell'otadata nella flash — deve corrispondere alla tabella delle partizioni |
| `OTADATA_SECTOR_1` | `0x10` (16) | Indice del settore della voce otadata 1 |
| `OTADATA_SECTOR_2` | `0x11` (17) | Indice del settore della voce otadata 2 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Settore di backup riservato — **deve corrispondere al `main.c` della factory app** |
| `OTADATA_BACKUP_SECTOR` | `0x0B` (11) | Indice del settore di backup |
| `OTADATA_ENTRY_SIZE` | `32` | Dimensione di una voce otadata (byte) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset del marcatore magico all'interno del settore di backup |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valore magico — segnala alla factory app che il backup è valido |
| `RELEASE_TIMEOUT_US` | `5,000,000` | Attesa massima di 5 s per il rilascio del pulsante |
| `POLL_INTERVAL_US` | `10,000` | Intervallo di polling di 10 ms durante l'attesa |

---

## Rapporto con la factory app

Il bootloader e la factory app formano un **handshake di recupero a due fasi**. Il bootloader scrive il backup e innesca l'avvio della factory app; la factory app legge il backup e ripristina l'instradamento OTA prima di mostrare qualsiasi interfaccia.

```
Custom Bootloader                    Flash @ 0xB000         Factory App
─────────────────                    ──────────────         ───────────
Write otadata copy
  + magic 0xAA55AA55  ─────────────►
Erase live otadata
  @ 0x10000
Software reset

                                                    Read magic @ 0xB040
                                                    magic == 0xAA55AA55 ─► YES
                                                    Restore entry1 @ 0x10000
                                                    Restore entry2 @ 0x11000
                                                    Erase backup  @ 0xB000
                                                    (User can power off safely)
                                                    (Next boot → OTA partition)
```

Vedi [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) per l'implementazione di `restore_otadata_from_backup` in `main.c`.

---

## Percorsi di integrazione

Il modulo fornisce due layout di directory corrispondenti a due metodi di integrazione con ESP-IDF:

### `bootloader_components/custom_bootloader/` (attuale, ESP-IDF 5.x)

Posizionata come **componente** accanto al progetto dell'app factory. ESP-IDF la individua automaticamente e collega gli hook al binario del bootloader in fase di build. Consigliata per i progetti ESP-IDF 5.x.

### `custom_bootloader/` (precedente)

Il metodo precedente di ESP-IDF: una directory `custom_bootloader` al livello root del progetto. Usata da ESP-IDF 4.x. Mantenuta per compatibilità.

Entrambi i percorsi compilano e collegano in modo identico; scegliere in base alla versione di ESP-IDF in uso.

---

## Confronto con i bootloader di altre schede

La scheda `ESP32_S3_WROOM_CAM` usa uno schema di hook del bootloader strutturalmente identico (`backup_and_erase_otadata`, `is_button_pressed`, `bootloader_after_init`) ma senza le funzioni di feedback del buzzer. Il bootloader di pibot_pendant_v1_0 estende questa base con un feedback audio adatto al buzzer fisico della pulsantiera.

| Funzionalità | ESP32_S3_WROOM_CAM | pibot_pendant_v1_0 |
|---|---|---|
| `bootloader_before_init` | ✅ (no-op) | ✅ (no-op) |
| `bootloader_after_init` | ✅ | ✅ |
| `backup_and_erase_otadata` | ✅ | ✅ |
| `is_button_pressed` | ✅ | ✅ |
| `buzzer_tone` / `beep_*` | ❌ | ✅ (GPIO26) |
| GPIO del pulsante di recovery | specifico della scheda | GPIO17 (BTN3) |

---

## Note di compilazione

- **Target**: ESP32 (Xtensa LX6 dual-core), memoria flash SPI da 8 MB
- **Versione di ESP-IDF**: 5.x
- **Dimensione del binario del bootloader**: ~18 816 byte (~0x4980) — determina l'indirizzo minimo del settore di backup
- **Offset della tabella delle partizioni**: `CONFIG_PARTITION_TABLE_OFFSET = 0xC000`
- **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** deve essere impostato nell'sdkconfig dell'**app factory** (non nell'sdkconfig del bootloader). Vedi `sdkconfig.8mb`.
- Log di debug: imposta `ENABLE_FACTORY_DEBUG_LOG=1` in `boards/pibot_pendant_v1_0/Factory/CMakeLists.txt`

---

## Moduli correlati

| Modulo | Ruolo |
|---|---|
| [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) | Applicazione factory: ripristina il backup di otadata, fornisce un'interfaccia per l'aggiornamento SD e la gestione delle partizioni |
| [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) | Board Support Package: driver LVGL, touch, encoder, pulsante, potenziometro e interruttore per il firmware principale |
| [pibot_pendant_v1_0_build_scripts](pibot_pendant_v1_0_build_scripts.md) | Script Python di automazione della build per le build delle varianti |

Per la mappatura dei pin hardware e gli schemi, vedi `docs/hardware/pibot-cnc-pendant-hardware-documentation.md`.  
Per i vincoli tecnici dell'app factory (dangerous-write, sdkconfig), vedi `docs/Factory/factory_app_technical_doc.md`.


## Documenti di progettazione (repository)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
- [bootloader_technical_doc](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/bootloader_technical_doc.md)
