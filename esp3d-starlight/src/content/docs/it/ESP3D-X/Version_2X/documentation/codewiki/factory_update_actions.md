---
title: "Azioni di aggiornamento di fabbrica"
---

# Azioni di aggiornamento di fabbrica

## Panoramica

Il modulo `factory_update_actions` implementa le **operazioni di recupero e aggiornamento** eseguite dall'applicazione della partizione di fabbrica. È il nucleo operativo del menu di recupero: flasha nuovo firmware o risorse dell'interfaccia da una scheda SD, passa da una all'altra le partizioni dell'applicazione OTA e ripristina il settore dati OTA, così che un ciclo di alimentazione dall'interno dell'ambiente di recupero riprenda sempre lo slot di applicazione corretto.

Questo modulo viene eseguito su ogni variante di scheda supportata. La logica è **identica su tutte le schede**; solo gli include del driver del display e le costanti di scalatura del layout (`FONT_WIDTH`, `BTN_CIRCLE_R`, `SCREEN_WIDTH`) differiscono tra le implementazioni. Ogni scheda ospita una propria copia in `boards/<board>/Factory/main/main.c`.

### Posizione nell'applicazione di fabbrica

L'applicazione di fabbrica è un'applicazione ESP-IDF autonoma memorizzata in una partizione flash `factory` dedicata, completamente separata dal firmware principale e indipendente da LVGL. La gerarchia dei moduli all'interno dell'app di fabbrica è:

```
Factory_Application_&_Bootloader
└── factory_app / factory_app_core
    ├── factory_app_entry        – app_main, hardware init
    ├── factory_menu_system      – menu rendering, navigation
    ├── factory_update_actions   ← THIS MODULE
    ├── factory_visual_feedback  – draw_progress, draw_result, draw_flashing_screen
    ├── factory_snapshot         – GPIO0 screen-capture helper (optional)
    └── factory_input_dispatch   – dispatch_button, touch_hint_hit_test
```

---

## Architettura

```mermaid
flowchart TD
    AppMain["app_main\n(factory_app_entry)"]
    Restore["restore_otadata_from_backup\n(startup - before anything else)"]
    Probe["probe_sd_files\n(refresh SD availability flags)"]
    Menu["factory_menu_system\n(user selection)"]
    Dispatch["execute_selected_action"]

    Boot["action_boot_partition\nboot_partition"]
    SDfw["action_sd_update\n(firmware flash)"]
    SDres["action_sd_update_res\n(resources flash)"]

    OtaAPI["ESP-IDF OTA API\nesp_ota_begin / write / end\nesp_ota_set_boot_partition"]
    FlashAPI["ESP-IDF Flash API\nesp_flash_read / write / erase\nesp_partition_write"]
    SDCard["SD Card\nesp3dfw.bin → .ok / .bad\nui_resources.bin → .ok / .bad"]
    Visual["factory_visual_feedback\ndraw_progress / draw_result\ndraw_flashing_screen"]
    Snapshot["factory_snapshot\n(ENABLE_SNAPSHOT soltanto)"]

    AppMain -->|"prima chiamata"| Restore
    AppMain -->|"menu pronto"| Probe
    Probe --> SDCard

    Menu --> Dispatch
    Dispatch --> Boot
    Dispatch --> SDfw
    Dispatch --> SDres

    Boot --> OtaAPI
    SDfw --> OtaAPI
    SDfw --> SDCard
    SDfw --> Visual
    SDfw -.->|"facoltativo"| Snapshot
    SDres --> FlashAPI
    SDres --> SDCard
    SDres --> Visual
    SDres -.->|"facoltativo"| Snapshot
    Restore --> FlashAPI
```

---

## Sottomoduli

Il modulo è suddiviso in tre aree funzionali, ciascuna documentata in dettaglio separatamente.

### 1. [Backup e ripristino dei dati OTA](factory_update_actions_otadata.md)

Implementa **`restore_otadata_from_backup`**. Chiamata una volta all'avvio — prima dell'inizializzazione del display, della SD o del menu — legge una copia di backup del settore dei dati OTA dell'ESP32 da un indirizzo flash riservato precedente alla tabella delle partizioni (`0xB000`), lo valida con un numero magico a 32 bit (`0xAA55AA55`) e lo riscrive nella posizione reale dei dati OTA (`0x10000`/`0x11000`). In questo modo si garantisce che il riavvio dall'ambiente di recovery riprenda lo slot principale dell'applicazione corretto senza intervento dell'utente.

Aspetti principali:
- Il backup è **scritto dal firmware principale** (in `esp444.cpp`) prima che esso cambi la partizione di boot in `factory`.
- Richiede `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` perché `0xB000` si trova sotto la prima voce della tabella delle partizioni.
- Dopo un ripristino riuscito, il settore di backup viene subito cancellato per impedire ripristini ripetuti nei boot successivi.
- Restituisce `false` (no-op) quando non è presente un backup valido: i normali avvi a freddo lo ignorano silenziosamente.

### 2. [Operazioni di flash della scheda SD](factory_update_actions_sd_flash.md)

Implementa **`probe_sd_files`**, **`action_sd_update`** e **`action_sd_update_res`**.

- **`probe_sd_files`** — Monta la scheda SD e verifica la presenza di `esp3dfw.bin` e `ui_resources.bin`. Imposta i flag booleani `sd_has_fw` e `sd_has_res` che il menu usa per mostrare/nascondere gli indicatori di disponibilità della SD. Viene chiamata all'avvio e dopo il ritorno da un aggiornamento fallito.

- **`action_sd_update(target_label)`** — Flash OTA completo del firmware: apre `esp3dfw.bin`, valida le dimensioni del file rispetto alla partizione di destinazione, chiama `esp_ota_begin` → esegue un ciclo di `esp_ota_write` in blocchi da 1 KB (aggiornando `draw_progress` a ogni iterazione) → chiama `esp_ota_end`, imposta la partizione di boot, rinomina il file in `esp3dfw.ok` e riavvia. In caso di errore, interrompe con `esp_ota_abort` e rinomina il file in `esp3dfw.bad`.

- **`action_sd_update_res`** — Flash della partizione delle risorse: apre `ui_resources.bin`, legge l'intestazione di build di 16 byte (`"ESP3"` + stringa di variante di 12 caratteri) per registrare le discrepanze di variante, cancella l'intera partizione di dati `ui_resources`, poi scrive in blocchi da 1 KB tramite `esp_partition_write`. In caso di successo rinomina il file in `ui_resources.ok` e riavvia; in caso di errore lo rinomina in `ui_resources.bad`.

### 3. [Partizione di boot e dispatch delle azioni](factory_update_actions_dispatch.md)

Implementa **`boot_partition`**, **`action_boot_partition`** e **`execute_selected_action`**.

- **`boot_partition(label)`** — Helper di basso livello: individua una partizione tramite etichetta con `esp_partition_find_first`, chiama `esp_ota_set_boot_partition` e poi `esp_restart`.

- **`action_boot_partition(label)`** — Wrapper dell'interfaccia: mostra una riga di stato (ad esempio "Booting app0…"), chiama `boot_partition` e mostra un errore tramite `show_status` se la partizione non viene trovata.

- **`execute_selected_action`** — Lo switch centrale di dispatch: legge il valore `menu_action_t` della voce di menu selezionata e instrada verso la funzione di azione corretta.

---

## Enumerazione `menu_action_t`

```c
typedef enum {
    MENU_ACTION_BOOT_APP0,         // Switch boot partition → app0, restart
    MENU_ACTION_BOOT_APP1,         // Switch boot partition → app1, restart
    MENU_ACTION_SD_UPDATE_APP0,    // Flash esp3dfw.bin → app0, restart
    MENU_ACTION_SD_UPDATE_APP1,    // Flash esp3dfw.bin → app1, restart
    MENU_ACTION_SD_UPDATE_RES,     // Flash ui_resources.bin → ui_resources partition, restart
} menu_action_t;
```

`MENU_ACTION_BOOT_APP1` e `MENU_ACTION_SD_UPDATE_APP1` vengono mostrati solo quando la partizione `app1` viene rilevata a runtime da `esp_partition_find_first`.

---

## Costanti principali

| Costante | Valore | Scopo |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Indirizzo reale del settore dei dati OTA |
| `OTADATA_SECTOR_SIZE` | `0x1000` (4 KB) | Unità di cancellazione della flash |
| `OTADATA_ENTRY_SIZE` | `32` byte | Dimensioni di una voce dei dati OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Indirizzo del backup precedente la tabella delle partizioni |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset all'interno del settore di backup per la parola magica |
| `BACKUP_MAGIC` | `0xAA55AA55` | Verifica che esista un backup reale |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Binario del firmware su SD |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Destinazione della ridenominazione in caso di successo |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Destinazione della ridenominazione in caso di errore |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Binario delle risorse su SD |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | Destinazione della ridenominazione in caso di successo |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | Destinazione della ridenominazione in caso di errore |

> ⚠️ `OTADATA_BACKUP_OFFSET` deve corrispondere esattamente al valore usato nel firmware principale (`esp444.cpp`). Una mancata corrispondenza impedisce silenziosamente il funzionamento del ripristino.

### Voce sdkconfig richiesta

```
CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y
```

L'applicazione di fabbrica scrive intenzionalmente negli indirizzi flash situati sotto la tabella delle partizioni (`0xB000`). Questo flag è obbligatorio affinché il ripristino dei dati OTA funzioni.

---

## Diagrammi del flusso di aggiornamento

### Flash del firmware (`action_sd_update`)

```mermaid
sequenceDiagram
    participant User
    participant D as execute_selected_action
    participant SD as Scheda SD (sdcard_mount / fopen)
    participant OTA as ESP-IDF OTA API
    participant V as factory_visual_feedback

    User->>D: Seleziona "SD → app0" o "SD → app1"
    D->>SD: sdcard_mount()
    SD-->>D: ESP_OK
    D->>SD: fopen("/sdcard/esp3dfw.bin", "rb")
    SD-->>D: FILE* fw_file
    D->>V: draw_flashing_screen()
    D->>OTA: esp_ota_begin(partition, fw_size, &handle)
    loop Blocchi da 1 KB fino a EOF
        D->>SD: fread(buf, 1, 1024, fw_file)
        D->>OTA: esp_ota_write(handle, buf, len)
        D->>V: draw_progress(written * 100 / fw_size)
    end
    D->>OTA: esp_ota_end(handle)
    D->>OTA: esp_ota_set_boot_partition(app0/app1)
    D->>SD: rename("esp3dfw.bin" → "esp3dfw.ok")
    D->>V: draw_result(true)
    D->>OTA: esp_restart()
```

### Flash delle risorse (`action_sd_update_res`)

```mermaid
sequenceDiagram
    participant D as action_sd_update_res
    participant SD as scheda SD
    participant P as partizione ui_resources
    participant V as factory_visual_feedback

    D->>SD: sdcard_mount()
    D->>SD: fopen("/sdcard/ui_resources.bin", "rb")
    D->>SD: fread(bin_hdr, 1, 16) - log "ESP3" + tag della variante
    D->>V: draw_flashing_screen()
    D->>P: esp_partition_erase_range(0, partition→size)
    loop Chunk da 1 KB fino a EOF
        D->>SD: fread(buf, 1, 1024)
        D->>P: esp_partition_write(offset, buf, len)
        D->>V: draw_progress(written * 100 / res_size)
    end
    D->>SD: rename("ui_resources.bin" → "ui_resources.ok")
    D->>V: draw_result(true)
    D->>P: esp_restart()
```

### Ripristino dei dati OTA (`restore_otadata_from_backup`)

```mermaid
flowchart TD
    A[app_main si avvia] --> B["esp_flash_read(NULL, &magic,\n0xB040, 4)"]
    B --> C{magic ==\n0xAA55AA55?}
    C -->|No / errore di lettura| Z[return false - salta il ripristino]
    C -->|Sì| D["Leggi entry1 @ 0xB000\nLeggi entry2 @ 0xB020\n(32 byte ciascuno)"]
    D --> E{Entrambe le voci\nsono tutte 0xFF?}
    E -->|Sì - OTA era quella predefinita di fabbrica| F[Salta la scrittura della partizione]
    E -->|No| G["esp_flash_erase_region\n(0x10000, 0x1000)\n(0x11000, 0x1000)"]
    G --> H["esp_flash_write entry1 → 0x10000\nesp_flash_write entry2 → 0x11000"]
    H --> I
    F --> I["esp_flash_erase_region\n(0xB000, 0x1000)\nCancella backup"]
    I --> J[return true]
```

---

## Varianti di scheda

Tutte le schede supportate condividono la stessa logica di aggiornamento. Le differenze si limitano all'inclusione del driver del display e a una chiamata di inizializzazione dell'espansore IO per il chip-select della scheda SD:

| Scheda | Driver LCD | SD CS | Note |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 | GPIO | Funzioni principali presenti; elementi dello slot `app1` nascosti (slot singolo) |
| `esp32_3248s035c` | ST7796 | GPIO | Modulo completo |
| `esp32_3248s035r` | ST7796 | GPIO | Modulo completo |
| `esp32s3_4827s043c` | ILI9485 | GPIO | Modulo completo |
| `esp32s3_8048_touch_lcd_7` | ST7262 (RGB) | CH422G EXIO3 | È richiesta l'inizializzazione dell'espansore IO CH422G I²C prima di qualsiasi accesso SD |
| `esp32s3_8048s043c` | ST7262 (RGB) | GPIO | Modulo completo |
| `esp32s3_8048s050c` | ST7262 (RGB) | GPIO | Modulo completo |
| `esp32s3_bzm_tft35_gt911` | ST7796 | GPIO | Modulo completo |
| `esp32s3_hmi43v3` | RM68120 (i80) | GPIO | Modulo completo |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | GPIO | Modulo completo |
| `pibot_pendant_v1_0` | ILI9341 | GPIO | Modulo completo + hook del bootloader personalizzato |

---

## Documentazione correlata

| Documento | Relazione |
|---|---|
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Sotto-modulo: backup e ripristino dei dati OTA |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | Sotto-modulo: operazioni di flash del firmware e delle risorse sulla scheda SD |
| [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) | Sotto-modulo: gestione della partizione di boot e dispatch delle azioni |
