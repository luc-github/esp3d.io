---
title: "ESP32-S3-WROOM-CAM Board Support Package"
---

# ESP32-S3-WROOM-CAM Board Support Package

Il modulo `esp32_s3_wroom_cam` è il Board Support Package (BSP) per il target **ESP32-S3-WROOM-CAM**. Si tratta di un nodo pulsantiera **headless** (nessun display, nessun buzzer) basato su ESP32-S3 con 16 MB di flash, 8 MB di PSRAM, una fotocamera integrata e USB OTG. A differenza dei fratelli incentrati sul display come [pibot_pendant_v1_0](pibot_pendant_v1_0_bsp.md), questa scheda espone tutte le uscite di diagnostica e di stato esclusivamente tramite UART/USB-CDC ed è pensata come bridge CNC connesso via WiFi con streaming della fotocamera facoltativo.

---

## Indice

1. [Profilo hardware](#profilo-hardware)
2. [Architettura del modulo](#architettura-del-modulo)
3. [Sottomoduli](#sottomoduli)
   - [Bootloader personalizzato](#bootloader-personalizzato)
   - [App di recovery di fabbrica](#app-di-recupero-di-fabbrica)
   - [Board Support Package (BSP)](#board-support-package-bsp)
   - [Script di build e varianti](#script-di-build-e-varianti)
4. [Layout della memoria flash](#layout-della-memoria-flash)
5. [Flusso di boot e recovery](#flusso-di-avvio-e-recupero)
6. [Varianti di build](#varianti-di-build)
7. [Istruzioni di build](#istruzioni-per-la-build)
8. [Principali differenze rispetto alle schede con display](#differenze-principali-rispetto-alle-schede-con-display)
9. [Vincoli hardware](#vincoli-hardware)

---

## Profilo hardware

| Proprietà | Valore |
|---|---|
| MCU | ESP32-S3 (Xtensa LX7 dual-core) |
| Flash | 16 MB SPI |
| PSRAM | 8 MB (SPI octal) |
| Connettività | WiFi 802.11 b/g/n (Bluetooth **escluso** — conflitto PSRAM su S3) |
| Display | **Nessuno** |
| Touch | **Nessuno** |
| Buzzer | **Nessuno** |
| Fotocamera | Sì (`CAMERA_SERVICE` — OV2640 o compatibile tramite `esp32_camera`) |
| USB | USB OTG (USB seriale tramite `USB_SERIAL_SERVICE`) |
| Pulsante di recovery | GPIO0 — pulsante BOOT (attivo LOW, pull-up interno, pin di strapping) |

> **Esclusione PSRAM/BT:** ESP32-S3 non può eseguire contemporaneamente 8 MB di PSRAM e Bluetooth a causa della condivisione RF. Questa scheda è **solo WiFi** per progetto; le varianti BT sono vietate dal sistema di build. Consulta [`cmake/sanity_check.cmake`](Build_and_Development_Tools.md) per la regola di verifica.

---

## Architettura del modulo

```mermaid
graph TD
    subgraph ESP32_S3_WROOM_CAM["Scheda ESP32-S3-WROOM-CAM"]
        BTL["Bootloader personalizzato\n(hooks.c)"]
        FAC["App di ripristino di fabbrica\n(main.c)"]
        BSP["Componente BSP\n(board_init.c)"]
        FW["Firmware OTA principale\n(ota_0 / ota_1)"]
    end

    subgraph Build["Sistema di build"]
        V["variants.py\n(VARIANTS + FACTORY_VARIANTS)"]
        C["common.py\n(build_variant / check_variant)"]
        BO["build_one.py\n(punto di ingresso CLI)"]
        BO --> C
        C --> V
    end

    subgraph Hardware["Periferiche hardware"]
        CAM["Telecamera\n(esp32_camera)"]
        USB["USB-seriale OTG\n(usb_serial)"]
        SD["Scheda SD"]
        GPIO0["GPIO0\npulsante BOOT"]
    end

    BTL -->|"GPIO0 tenuto premuto → recovery"| FAC
    BTL -->|"Avvio normale"| FW
    FAC -->|"esp3dfw.bin trovato"| SD
    FAC -->|"Scrittura OTA + set_boot"| FW
    BSP --> CAM
    BSP --> USB
    FW --> BSP

    Build -->|"idf.py build"| FW
    Build -->|"idf.py build (cartella Factory)"| FAC
```

---

## Sottomoduli

### Bootloader personalizzato

**Percorsi:**
- `boards/ESP32_S3_WROOM_CAM/Factory/bootloader_components/custom_bootloader/hooks.c` — componente bootloader ESP-IDF (usato dalla build del progetto factory)
- `boards/ESP32_S3_WROOM_CAM/Factory/custom_bootloader/hooks.c` — copia sorgente con l'insieme completo delle funzioni

Il bootloader personalizzato implementa il **trigger di recupero hardware** tramite l'API dei bootloader hooks di ESP-IDF. Non è presente alcun feedback visivo o acustico; tutti i log vengono inviati alla UART di debug della ROM.

#### Funzioni principali

| Funzione | Visibilità | Scopo |
|---|---|---|
| `bootloader_hooks_include()` | Pubblico (anchor del linker) | Forza l'ingresso dell'oggetto hook nel link del bootloader |
| `bootloader_before_init()` | Pubblico | Riservata; attualmente vuota |
| `bootloader_after_init()` | Pubblico | Rilevamento di GPIO0 e dispatch del recupero (logica principale) |
| `is_button_pressed(pin)` | Statica | Lettura GPIO con debounce — campiona 5× in 25 ms, restituisce true se ≥ 3 letture sono LOW |
| `backup_and_erase_otadata()` | Statica | Copia entrambi i settori otadata nel settore flash di backup, poi cancella otadata |

#### Sequenza del trigger di recupero

```mermaid
sequenceDiagram
    participant ROM as ROM Bootloader
    participant HOOK as hooks.c (bootloader_after_init)
    participant FLASH as SPI Flash

    ROM->>HOOK: bootloader_after_init()
    HOOK->>HOOK: Configura GPIO0 (input + pull-up), attendi 100 ms
    HOOK->>HOOK: is_button_pressed(0)?

    alt GPIO0 non premuto - avvio normale
        HOOK-->>ROM: return immediatamente
    else GPIO0 premuto - attendi il rilascio
        HOOK->>HOOK: Controlla ogni 10 ms finché non viene rilasciato o fino al timeout di 5 s
        alt Pulsante tenuto premuto per più di 5 s
            HOOK-->>ROM: return (annulla il recupero, avvio normale)
        else Pulsante rilasciato entro 5 s
            HOOK->>FLASH: Lettura del settore otadata 1 (0x10000, 32 B)
            HOOK->>FLASH: Lettura del settore otadata 2 (0x11000, 32 B)
            HOOK->>FLASH: Cancellazione del settore di backup (0xF000)
            HOOK->>FLASH: Scrittura di entry1 a 0xF000, entry2 a 0xF020, magic 0xAA55AA55 a 0xF040
            HOOK->>FLASH: Cancellazione del settore otadata 1 (0x10000)
            HOOK->>FLASH: Cancellazione del settore otadata 2 (0x11000)
            HOOK->>ROM: esp_rom_software_reset_system()
            Note over ROM: Secondo avvio con otadata vuoto - partizione factory selezionata
        end
    end
```

#### Costanti della memoria flash (ambito bootloader)

```
BOOT_BUTTON_PIN       = GPIO0
OTADATA_OFFSET        = 0x10000   (size 0x2000 — 2 × 4 KB sectors)
OTADATA_BACKUP_OFFSET = 0xF000    (last sector of the NVS region)
BACKUP_MAGIC          = 0xAA55AA55
RELEASE_TIMEOUT_US    = 5,000,000 (5 s)
POLL_INTERVAL_US      = 10,000    (10 ms)
```

> **Perché nessun display/buzzer?** La scheda ESP32-S3-WROOM-CAM non ha un pannello né hardware audio. Confronta con [pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md), che aggiunge le chiamate `beep_confirm()` / `beep_short()` allo stesso flusso di recupero.

---

### App di recupero di fabbrica

**Percorso:** `boards/ESP32_S3_WROOM_CAM/Factory/main/main.c`

Un'applicazione C minimale che occupa la partizione `factory`. Esegue solo quando il bootloader seleziona factory (ovvero dopo una cancellazione dell'otadata innescata dal recupero). L'output è **solo UART/USB-CDC** — niente LVGL, nessun driver del display.

#### Punto di ingresso: `app_main()`

```mermaid
flowchart TD
    A([app_main]) --> B[restore_otadata_from_backup]
    B --> C{Magic del backup\n0xAA55AA55\ntrovato?}
    C -- Sì --> D[Cancella la partizione otadata\nScrivi entry1 all'offset 0\nScrivi entry2 all'offset 0x1000\nInvalida magic a 0]
    C -- No --> E[Salta il ripristino]
    D --> F
    E --> F[sdcard_mount]
    F --> G{SD montata?}
    G -- No --> H[Log di avviso]
    H --> R
    G -- Sì --> I{/sdcard/esp3dfw.bin\npresente?}
    I -- No --> J[ESP_ERR_NOT_FOUND]
    J --> S[sdcard_unmount]
    S --> R
    I -- Sì --> K[esp_ota_begin su next_update_partition]
    K --> L[Stream fread verso esp_ota_write\nchunk da 4 KB]
    L --> M[esp_ota_end]
    M --> N[esp_ota_set_boot_partition]
    N --> O[rinomina in /sdcard/esp3dfw.ok]
    O --> P[Ritardo 3 s]
    P --> Q([esp_restart - avvia il nuovo firmware])
    N -- fallito --> ERR[rinomina in /sdcard/esp3dfw.bad\nLog di errore]
    ERR --> R
    R[Attesa 10 s] --> T([esp_restart - torna all'ultimo slot OTA valido])
```

#### Comportamenti principali

| Comportamento | Dettaglio |
|---|---|
| Ripristino di otadata | Chiamato per primo, prima dell'inizializzazione di NVS, per impedire che il settore di backup venga sovrascritto |
| Nome file del firmware | `/sdcard/esp3dfw.bin` |
| Marcatore di successo | Rinominato in `/sdcard/esp3dfw.ok` |
| Marcatore di errore | Rinominato in `/sdcard/esp3dfw.bad` (solo nel percorso di errore di flash) |
| Dimensione del chunk | 4 096 byte (`static uint8_t buf[4096]` allocato sullo stack) |
| Registrazione dell'avanzamento | Ogni 64 KB tramite `ESP_LOGI` |
| Riavvio senza aggiornamento | Ritardo di 10 s, poi `esp_restart()` (torna all'ultimo slot OTA valido) |

#### Dipendenze (Factory App)

```mermaid
graph LR
    MAIN["main.c"] --> SDCARD["sdcard.h / sdcard.c\n(sdcard_mount / sdcard_unmount)"]
    MAIN --> HW["hw_config.h\n(costanti dei pin della scheda)"]
    MAIN --> VER["version.h\n(stringa VERSION_BOOTLOADER)"]
    MAIN --> OTA["esp_ota_ops\n(IDF - OTA write/end/set_boot)"]
    MAIN --> FLASH["esp_flash\n(IDF - lettura/scrittura flash grezza)"]
    MAIN --> PART["esp_partition\n(IDF - ricerca/eliminazione/scrittura partizione)"]
```

---

### Board Support Package (BSP)

**Percorso:** `boards/ESP32_S3_WROOM_CAM/components/bsp/board_init.c`

Il BSP è volutamente minimale perché questa scheda non ha display, touch o encoder. Espone un'API standard `board_init.h` che il livello di piattaforma del firmware chiama all'avvio.

#### Superficie dell'API

| Simbolo | Restituisce | Descrizione |
|---|---|---|
| `board_init()` | `esp_err_t` | Inizializzazione hardware di primo livello — fotocamera (opzionale), nessun display |
| `board_get_name()` | `const char *` | Restituisce `BOARD_NAME_STR` da `board_config.h` |
| `board_get_version()` | `const char *` | Restituisce `BOARD_VERSION_STR` da `board_config.h` |
| `board_init_usb()` | `esp_err_t` | Avvia il task seriale USB (`usb_serial_create_task`) — protetto da `ESP3D_USB_SERIAL_FEATURE` |
| `board_deinit_usb()` | `esp_err_t` | Elimina il task seriale USB — protetto da `ESP3D_USB_SERIAL_FEATURE` |

#### Logica di `board_init()`

```mermaid
flowchart LR
    A([board_init]) --> B[esp3d_log nome della scheda]
    B --> C{ESP3D_CAMERA_FEATURE\nabilitata?}
    C -- Sì --> D[esp32_camera_init\ncon esp3dCameraConfig]
    D --> E{Inizializzazione OK?}
    E -- No --> F[esp3d_log_e\nnon bloccante, continua]
    E -- Sì --> G
    F --> G
    C -- No --> G([return ESP_OK])
```

> **La camera è non bloccante:** Un errore nell'inizializzazione della camera non interrompe l'avvio del firmware. Questo consente al firmware di funzionare in modalità degradata se il sensore è assente o difettoso.

#### Protezioni delle funzionalità in fase di compilazione

```c
#if ESP3D_USB_SERIAL_FEATURE   // USB serial task management
#if ESP3D_CAMERA_FEATURE       // Camera sensor init
```

Questi corrispondono ai flag `OPTION()` di CMake (`USB_SERIAL_SERVICE`, `CAMERA_SERVICE`) tramite `cmake/features.cmake`. Vedi [Build_Development_Tools](Build_and_Development_Tools.md) per la pipeline delle funzionalità.

#### Confronto BSP con le schede con display

Il BSP di questa scheda è molto più semplice rispetto alle schede simili con display:

| Funzione BSP | ESP32-S3-WROOM-CAM | pibot_pendant_v1_0 | esp32_3248s035c |
|---|---|---|---|
| `board_init` | Solo camera | Display + Touch + Encoder + Buzzer + Potenziometro | Display + Touch |
| `increase_lvgl_tick` | **Assente** | ✓ | ✓ |
| `lvgl_flush_cb` | **Assente** | ✓ | ✓ |
| `touch_read_cb` | **Assente** | ✓ | ✓ |
| `encoder_read_cb` | **Assente** | ✓ | ✗ |
| `board_init_usb` | ✓ | **Assente** | **Assente** |
| Inizializzazione camera | ✓ | **Assente** | **Assente** |

---

### Script di build e varianti

**Percorso:** `boards/ESP32_S3_WROOM_CAM/build_scripts/`

Tre file Python replicano lo schema usato in tutte le schede di questo repository.

#### `build_one.py`

Punto di ingresso CLI. Accetta un singolo nome di variante più flag opzionali.

```
python build_one.py <variant_name> [--clean] [--check]
```

- `--clean` — rimuove la directory di build e l'output dell'installer, quindi esce
- `--check` — esegue `idf.py reconfigure` (solo CMake) senza una build completa

#### `common.py`

Helper condivisi. Responsabilità principali:

| Funzione | Scopo |
|---|---|
| `build_variant(config)` | Coordina clean → build cmake → report dimensioni → copia degli artefatti factory → generazione della flash map |
| `check_variant(config)` | Esegue solo la riconfigurazione CMake (controllo rapido di validità) |
| `copy_factory_artifacts(cmake_args)` | Copia i binari di bootloader/partizione da `Factory/installer/ESP3D-FACTORY_16MB/` nella directory dell'installer della variante |
| `build_config_name(cmake_args)` | Deriva `ESP32_S3_WROOM_CAM_16MB_<radio>_<firmware>` dai flag CMake |
| `generate_flash_map(config)` | Chiama `tools/flash_scripts/flash_mgr.py --generate` per la directory dell'installer |
| `_ensure_clean_build_dir(build_dir)` | Svuota la directory di build se in precedenza era stata usata per un `IDF_TARGET` diverso |
| `_build_missing_factory(source_dir)` | Avvia automaticamente la build factory quando i suoi artefatti sono assenti |

**Imposizione di IDF_TARGET:** tutti i comandi di build e check impostano in modo rigido `env["IDF_TARGET"] = "esp32s3"`. Questo impedisce la selezione del chip sbagliato anche se l'ambiente della shell è diverso.

**Supporto per la build parallela:** `CMAKE_BUILD_PARALLEL_LEVEL` viene inoltrato da un argomento `--jobs=N` passato da `build_mgr.py` (idf.py non ha l'opzione CLI `-j`).

#### `variants.py`

Definisce i dizionari `VARIANTS` (firmware principale) e `FACTORY_VARIANTS` (ripristino di fabbrica) utilizzati da `build_one.py` e dal `build_mgr.py` di primo livello.

```mermaid
graph LR
    subgraph FACTORY_VARIANTS
        FV["factory_16mb\ncwd=Factory/\nbuild_dir=Factory/build/factory_16mb"]
    end
    subgraph VARIANTS
        V1["16mb_wifi_grbl\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_grbl_cam"]
        V2["16mb_wifi_fluidnc\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_fluidnc_cam"]
        V3["16mb_wifi_grblhal\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_grblhal_cam"]
    end
    FV -->|"artefatti di bootloader + partizione\ncopiati in installer/ della variante"| V1
    FV --> V2
    FV --> V3
```

##### `make_variant_args(*on_flags)`

Genera la lista di argomenti CMake per una variante. Inizia impostando su OFF **tutte** le opzioni note relative a scheda e funzionalità (per impedire che valori obsoleti della cache CMake si propaghino tra le build incrementali), quindi attiva solo i flag elencati esplicitamente:

```python
DEFAULT_OFF_CMAKE_ARGS = []
for option in ROOT_CMAKE_OPTIONS:
    DEFAULT_OFF_CMAKE_ARGS.extend(["-D", f"{option}=OFF"])

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

Ciò garantisce build deterministiche e riproducibili, indipendentemente dallo stato della cache CMake locale.

---

## Layout della memoria flash

Il layout seguente è derivato da `Factory/partitions/partitions_16mb.csv` e dalle costanti incorporate in `hooks.c` / `main.c`.

```
Address        Size     Label / Purpose
─────────────────────────────────────────────────────────────
0x0000_0000    varies   Bootloader (custom hooks compiled in)
0x000D_000     12 KB    NVS region (0xD000–0xFFFF)
  └─ 0x000F_000  4 KB  ← Bootloader backup sector for otadata
0x0001_0000    8 KB     otadata (2 × 4 KB sectors)
  ├─ 0x0001_0000  4 KB  otadata sector 1
  └─ 0x0001_1000  4 KB  otadata sector 2
  ...
  factory partition      Factory recovery app (this module)
  ota_0 partition        Main firmware slot A
  ota_1 partition        Main firmware slot B (OTA target)
```

### Layout del settore di backup (a 0xF000)

```
Offset   Size     Content
──────────────────────────────────────
0x000    32 B     otadata entry 1 (copy of sector 1)
0x020    32 B     otadata entry 2 (copy of sector 2)
0x040     4 B     Magic: 0xAA55AA55 (valid backup marker)
0x044    rest     0xFF (erased flash)
```

La parola magica in `0xF040` è l'handshake tra il bootloader e l'app di fabbrica:
- **Bootloader** scrive la parola magica dopo aver completato il backup → segnala all'app di fabbrica di ripristinare
- **Factory app** legge la parola magica, ripristina le voci, poi scrive `0x00000000` per invalidarla

---

## Flusso di avvio e recupero

```mermaid
stateDiagram-v2
    [*] --> PowerOn

    PowerOn --> BootloaderInit : La ROM carica il bootloader personalizzato

    BootloaderInit --> CheckButton : bootloader_after_init()\nGPIO0 configurato, stabilizzazione 100 ms

    CheckButton --> NormalBoot : GPIO0 HIGH (non premuto)
    CheckButton --> WaitRelease : GPIO0 LOW (premuto)

    WaitRelease --> AbortRecovery : Premuto per > 5 s
    WaitRelease --> BackupOtadata : Rilasciato entro 5 s

    AbortRecovery --> NormalBoot : Il boot normale prosegue

    BackupOtadata --> EraseOtadata : Backup scritto in 0xF000
    EraseOtadata --> SoftwareReset : Settori otadata cancellati

    SoftwareReset --> BootloaderInit : Secondo boot - otadata vuoto

    NormalBoot --> SelectPartition : Il bootloader legge otadata
    SelectPartition --> FactoryApp : otadata vuoto → factory selezionata
    SelectPartition --> MainFirmware : otadata valido → slot OTA selezionato

    FactoryApp --> RestoreOtadata : Legge il magic a 0xF040
    RestoreOtadata --> MountSD : otadata ripristinato, magic invalidato
    MountSD --> FlashFirmware : esp3dfw.bin trovato su SD
    MountSD --> Reboot10s : SD non disponibile o nessun file
    FlashFirmware --> RebootApp : Scrittura OTA + set_boot_partition
    Reboot10s --> MainFirmware : Torna all'ultimo slot OTA valido
    RebootApp --> MainFirmware : Avvia il firmware appena flashato

    MainFirmware --> Running : board_init() → fotocamera + seriale USB
    Running --> [*]
```

---

## Varianti di build

Tutte le varianti condividono la seguente configurazione base:

| Flag CMake | Valore |
|---|---|
| `ESP32_S3_WROOM_CAM` | ON |
| `MEMORY_16_MB` | ON |
| `PSRAM_8_MB` | ON |
| `USB_SERIAL_SERVICE` | ON |
| `WIFI_SERVICE` | ON |
| `ESP3D_AUTHENTICATION` | ON |
| `SD_CARD_SERVICE` | ON |
| `CAMERA_SERVICE` | ON |
| `MDNS_SERVICE` | ON |
| `WEB_SERVICES` | ON |
| `WEBUI_SERVER` | ON |
| `TIME_SERVICE` | ON |
| `UPDATE_SERVICE` | ON |

### Matrice delle varianti

| Nome variante | `TARGET_FW_*` | Directory di build | Directory installer |
|---|---|---|---|
| `16mb_wifi_grbl` | `GRBL` | `build/16mb_wifi_grbl_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_grbl/` |
| `16mb_wifi_fluidnc` | `FLUIDNC` | `build/16mb_wifi_fluidnc_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_fluidnc/` |
| `16mb_wifi_grblhal` | `GRBLHAL` | `build/16mb_wifi_grblhal_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_grblhal/` |
| `factory_16mb` | N/A | `Factory/build/factory_16mb` | `Factory/installer/ESP3D-FACTORY_16MB/` |

> **Dipendenza dagli artefatti di fabbrica:** tutte e tre le varianti principali richiedono che la variante di fabbrica venga compilata per prima. `common.py::copy_factory_artifacts()` avvia automaticamente `factory_16mb` se la sua directory di output è assente.

### Note sull'interazione tra le funzionalità

- **Telecamera + WiFi:** funzionano entrambe simultaneamente. I buffer dei frame della telecamera vengono allocati dalla PSRAM (`MALLOC_CAP_SPIRAM`) per evitare di esaurire la DRAM.
- **Nessun Bluetooth:** BT è escluso incondizionalmente da `cmake/sanity_check.cmake`.
- **WebUI disponibile:** `WEBUI_SERVER=ON` abilita l'interfaccia web integrata su WiFi. SSDP è OFF per questa scheda.
- **Il link CNC è seriale USB:** `USB_SERIAL_SERVICE=ON`. Client e server socket sono entrambi OFF. Vedi il modello di trasporto WiFi/CNC nella [panoramica dell'architettura](Core_Platform_and_Infrastructure.md).

---

## Modifiche alla build a14

- Il nome della directory dell'installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e ricorre a `build_config_name()` prima di qualsiasi configure; `copy_factory_artifacts(cmake_args, build_dir)` lo usa anch'esso.
- Nuova variante `16mb_wifi_marlin` (preparazione per Marlin, `TARGET_FW_MARLIN=ON`, link CNC seriale USB, WiFi + WebUI, telecamera, SD).

---

## Istruzioni per la build

### Prerequisiti

- ESP-IDF v5.4.3 installato e con l'ambiente inizializzato
- Variabile di ambiente `IDF_PATH` impostata (oppure aggiorna `common.py`)
- Python 3.x

### Compilare una singola variante

```bash
cd boards/ESP32_S3_WROOM_CAM/build_scripts

# Build FluidNC variant
python build_one.py 16mb_wifi_fluidnc

# Build GRBL variant with a clean first
python build_one.py 16mb_wifi_grbl --clean

# CMake-only sanity check (no compile)
python build_one.py 16mb_wifi_grblhal --check

# Build factory recovery app
python build_one.py factory_16mb
```

### Flash

```bash
idf.py -B build/16mb_wifi_fluidnc_cam flash monitor
```

### Ripristino di fabbrica tramite scheda SD

1. Copia il binario principale del firmware nella radice della scheda SD come `esp3dfw.bin`
2. Tieni premuto GPIO0 (pulsante BOOT) all'accensione
3. Rilascia quando la scheda si resetta (entro 5 s dalla pressione)
4. L'app di fabbrica flasha `esp3dfw.bin` su `ota_0` e si riavvia
5. In caso di successo, `esp3dfw.bin` viene rinominato `esp3dfw.ok` sulla scheda SD
6. In caso di errore, `esp3dfw.bin` viene rinominato `esp3dfw.bad` per la diagnosi

---

## Differenze principali rispetto alle schede con display

Questa scheda omette deliberatamente i sottosistemi presenti in tutte le schede con display:

| Sottosistema | Schede con display | ESP32-S3-WROOM-CAM |
|---|---|---|
| Driver display (SPI/RGB/I80) | **Richiesto** | **Assente** |
| Inizializzazione LVGL + timer di tick | **Richiesto** | **Assente** |
| Controller touch | **Richiesto** | **Assente** |
| Feedback del buzzer nel bootloader | presente in pibot_pendant_v1_0 | **Assente** |
| Interfaccia grafica dell'app di fabbrica | Menu completi + GFX | **Solo UART/USB-CDC** |
| Encoder / potenziometro | pibot_pendant_v1_0 | **Assente** |
| Fotocamera | assente su tutte le schede con display | **Presente** |
| USB seriale come collegamento CNC principale | Raro | **Standard** |
| PSRAM | 0–4 MB sulle altre | **8 MB** |

L'assenza di LVGL significa che nessun sottosistema di [Framework UI e schermate](UI_Framework_and_Screens.md) viene compilato per questo target. `board_init.c` non chiama `init_lvgl()`, `increase_lvgl_tick()` né alcuna callback di flush del display.

---

## Vincoli hardware

### Memoria

| Modalità | DRAM disponibile approssimativa |
|---|---|
| WiFi attivo | ~75 KB (prima delle allocazioni in PSRAM) |
| Bluetooth | **Non supportato** |

I buffer dei frame della fotocamera vengono allocati nella PSRAM (`MALLOC_CAP_SPIRAM`). Gli 8 MB di PSRAM disponibile rendono questa scheda molto meno vincolata rispetto ai target con sola DRAM per i carichi di lavoro della fotocamera e del web.

### Attenzione allo strapping di GPIO0

GPIO0 è un pin di strapping dell'ESP32-S3. Il pull-up interno è abilitato dall'hook del bootloader (`gpio_ll_pullup_en`). I circuiti esterni collegati a GPIO0 non devono tenerlo a LOW all'accensione, a meno che non si intenda eseguire un ripristino di fabbrica.

### Ordine di inizializzazione di USB OTG

`board_init_usb()` viene chiamato separatamente da `board_init()`. Il layer di piattaforma deve chiamarli entrambi in sequenza:

```c
board_init();       // Camera init (non-blocking on failure)
board_init_usb();   // USB serial task start
```

USB OTG e la UART standard possono entrambi registrare i log contemporaneamente.

### Applicazione del sistema di build

- `IDF_TARGET` è impostato forzatamente a `esp32s3` in ogni chiamata `subprocess.run()`: le sovrascritture esterne dell'ambiente vengono ignorate.
- La funzione di supporto `_ensure_clean_build_dir()` scrive un file marker `.idf_target` e pulisce la directory di build in caso di mancata corrispondenza del target, prevenendo una contaminazione silenziosa tra target diversi.

---

## Documentazione correlata

- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — BSP di riferimento con display abilitato e stack LVGL completo
- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — Bootloader con feedback di recupero del buzzer (confronto)
- [Build_Development_Tools.md](Build_and_Development_Tools.md) — `build_mgr.py`, convenzioni delle varianti, `sanity_check.cmake`
- [Communication_Transports.md](Communication_Transports.md) — Trasporti seriale USB, socket WiFi e WebSocket
- [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) — Host GCode, target FluidNC / GRBL / grblHAL
- [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Indicazioni su heap e frammentazione
- [docs/features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Matrice di compatibilità delle funzionalità


## Documenti di design (repository)

- [camera](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/camera.md)
