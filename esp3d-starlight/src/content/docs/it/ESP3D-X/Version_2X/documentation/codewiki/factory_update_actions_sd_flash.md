---
title: "Factory — Azioni di aggiornamento flash da SD"
---

# Factory — Azioni di aggiornamento flash da SD

## Introduzione

`factory_update_actions_sd_flash` è il sotto-modulo dell'applicazione di recupero
factory responsabile del **flash del firmware e delle risorse UI da una scheda SD
nella memoria flash interna**. Fornisce tre funzioni che costituiscono il nucleo del
percorso di aggiornamento basato su SD:

| Funzione | Scopo |
|---|---|
| `probe_sd_files` | Scansione SD non distruttiva — rileva quali file di aggiornamento sono presenti |
| `action_sd_update` | Flasha `esp3dfw.bin` dalla SD in una partizione app OTA denominata |
| `action_sd_update_res` | Flasha `ui_resources.bin` dalla SD nella partizione dati `ui_resources` |

Queste funzioni sono trasversali alle schede: la stessa logica è replicata all'interno
di `Factory/main/main.c` di ciascuna scheda, differenziandosi solo per l'include del
driver del display e per alcune costanti di layout specifiche della scheda tra le varianti.

---

## Contesto nell'applicazione Factory

L'applicazione di recupero factory è un'app ESP-IDF autonoma memorizzata in una
partizione `factory` dedicata. Vi si accede sia dal bootloader personalizzato
(schede con un pulsante fisico di recupero) sia tramite il trigger software
`[ESP444]FACTORY` del firmware principale. Vedi [factory_app_entry.md](factory_app_entry.md)
per il punto di ingresso completo dell'applicazione factory e
[factory_update_actions_otadata.md](factory_update_actions_otadata.md) per il
passaggio di ripristino dei dati OTA che viene eseguito prima della visualizzazione del menu.

```mermaid
graph TD
    subgraph "App Factory"
        A[app_main] --> B[restore_otadata_from_backup]
        B --> C[draw_menu]
        C --> D{L'utente seleziona l'azione}
        D --> E[execute_selected_action]
        E --> F[action_boot_partition]
        E --> G["action_sd_update(label)"]
        E --> H[action_sd_update_res]
    end

    subgraph factory_update_actions_sd_flash - questo modulo
        I[probe_sd_files]
        G
        H
    end

    C --> I
    G --> I
    H --> I

    style G fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
    style H fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
    style I fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
```

### Posizione del modulo nella gerarchia Factory

```mermaid
graph TD
    FA["Applicazione_Factory_&_Bootloader"]
    APP["factory_app / factory_app_core"]
    CORE["factory_core"]
    UA["factory_update_actions"]
    OTAD["factory_update_actions_otadata"]
    FLASH["factory_update_actions_sd_flash ◀ questo modulo"]
    DISP["factory_update_actions_dispatch"]

    FA --> APP --> CORE --> UA
    UA --> OTAD
    UA --> FLASH
    UA --> DISP

    style FLASH fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
```

Moduli fratelli:

- [`factory_update_actions_otadata.md`](factory_update_actions_otadata.md) —
  ripristina il backup OTA-data all'avvio, così uno spegnimento dalla recovery
  riporta alla partizione dell'applicazione corretta.
- [`factory_update_actions.md`](factory_update_actions.md) — panoramica del
  modulo principale, che copre tutti e tre i sottomoduli di update-action
  insieme.

---

## Panoramica del componente

### `probe_sd_files`

Monta la scheda SD, prova ad aprire ciascun file di aggiornamento previsto e
imposta i flag globali `sd_has_fw` / `sd_has_res`. Questi flag vengono letti da
`draw_sd_indicators()` (parte di [factory_visual_feedback](factory_menu_system.md))
per mostrare o nascondere le etichette "FW" e "RES" nell'intestazione del menu.

```mermaid
flowchart LR
    A([probe_sd_files]) --> B{sdcard_mount}
    B -- fallito --> Z([return - i flag restano false])
    B -- ok --> C{fopen esp3dfw.bin}
    C -- trovato --> D[sd_has_fw = true\nfclose]
    C -- non trovato --> E[sd_has_fw = false]
    D --> F{fopen ui_resources.bin}
    E --> F
    F -- trovato --> G[sd_has_res = true\nfclose]
    F -- non trovato --> H[sd_has_res = false]
    G --> I([sdcard_unmount])
    H --> I
```

**Punti di chiamata:**
- `app_main` — chiamato una volta durante l'inizializzazione, prima della prima
  `draw_menu`.
- `action_sd_update` (percorso di errore) — chiamato dopo un tentativo di flash
  fallito, così che il menu ridisegnato rifletta lo stato attuale della SD (la
  ridenominazione in `.bad` avrà rimosso il `.bin` originale).
- `action_sd_update_res` (percorso di errore) — stesso motivo.

---

### `action_sd_update`

Esegue il flash di un binario del firmware dalla scheda SD in una partizione di
applicazione OTA denominata, usando l'API OTA di ESP-IDF. L'etichetta della
partizione di destinazione viene passata da chi chiama la funzione (`"app0"` o
`"app1"`), il che permette alla stessa funzione di servire entrambe le voci di
menu.

#### Flash del firmware — percorso di successo

```mermaid
sequenceDiagram
    participant M as Smistamento del menu
    participant U as action_sd_update
    participant SD as Scheda SD
    participant OTA as ESP-IDF OTA API
    participant DISP as Display (visual_feedback)
    participant SNAP as Snapshot (ENABLE_SNAPSHOT)

    M->>U: action_sd_update("app0")
    U->>OTA: esp_partition_find_first(APP, label)
    OTA-->>U: update_part
    U->>SD: sdcard_mount()
    SD-->>U: ESP_OK
    U->>SD: fopen("/sdcard/esp3dfw.bin")
    SD-->>U: fw_file
    U->>SD: fseek/ftell - ottieni fw_size
    U->>DISP: draw_flashing_screen()
    U->>SNAP: snapshot_check()
    U->>OTA: esp_ota_begin(update_part, fw_size)
    OTA-->>U: ota_handle

    loop Ogni chunk da 1024 byte finché scritti == fw_size
        U->>SD: fread(buf, 1, 1024, fw_file)
        SD-->>U: read_len byte
        U->>OTA: esp_ota_write(ota_handle, buf, read_len)
        U->>DISP: draw_progress(percent) [alla variazione della percentuale]
        U->>SNAP: snapshot_check()
    end

    U->>SD: fclose(fw_file)
    U->>OTA: esp_ota_end(ota_handle)
    U->>OTA: esp_ota_set_boot_partition(update_part)
    U->>DISP: draw_result(true, "Success! Rebooting...")
    U->>SNAP: snapshot_check()
    U->>SD: rinomina esp3dfw.bin → esp3dfw.ok
    U->>SD: sdcard_unmount()
    U->>OTA: esp_restart()
```

#### Flash del firmware — Percorsi di errore

```mermaid
flowchart TD
    A([action_sd_update]) --> B{Partizione trovata?}
    B -- No --> ERR1[show_status\nPartizione non trovata!]
    B -- Sì --> C{sdcard_mount OK?}
    C -- No --> ERR2[show_status\nNessuna scheda SD!]
    C -- Sì --> D{fopen esp3dfw.bin OK?}
    D -- No --> ERR3[show_status\nNessun esp3dfw.bin su SD!]
    D -- Sì --> E{0 < fw_size ≤ dimensione partizione?}
    E -- No --> ERR4[show_status\nDimensione firmware non valida!]
    E -- Sì --> F{esp_ota_begin OK?}
    F -- No --> ERR5[show_status\nAvvio OTA non riuscito!]
    F -- Sì --> G[Ciclo dei chunk]
    G --> H{Tutti i chunk scritti?}
    H -- errore di lettura --> FAIL
    H -- errore di scrittura --> FAIL
    H -- Sì --> I{esp_ota_end OK?}
    I -- No --> FAIL
    I -- Sì --> J{set_boot_partition OK?}
    J -- No --> FAIL
    J -- Sì --> K["rinomina → .ok\nesp_restart()"]

    FAIL[ok = false] --> L[esp_ota_abort\ndraw_result false]
    L --> N["rinomina → .bad\nsdcard_unmount"]
    N --> O[probe_sd_files]
    O --> P[draw_menu]

    ERR1 & ERR2 & ERR3 & ERR4 & ERR5 --> Q([return])
```

---

### `action_sd_update_res`

Flasha un binario di risorse dell'interfaccia web dalla scheda SD nella partizione DATA
`ui_resources`. Questo percorso usa l'API di partizione grezza (`esp_partition_erase_range` +
`esp_partition_write`) perché `ui_resources` è una partizione DATA, non una partizione app OTA,
e non ha metadati di integrità OTA.

#### Flash delle risorse — Percorso corretto

```mermaid
sequenceDiagram
    participant M as Dispatch del menu
    participant U as action_sd_update_res
    participant SD as Scheda SD
    participant PART as ESP-IDF Partition API
    participant DISP as Display (visual_feedback)
    participant SNAP as Snapshot (ENABLE_SNAPSHOT)

    M->>U: action_sd_update_res()
    U->>PART: esp_partition_find_first(DATA, "ui_resources")
    PART-->>U: res_part
    U->>SD: sdcard_mount()
    SD-->>U: ESP_OK
    U->>SD: fopen("/sdcard/ui_resources.bin")
    SD-->>U: res_file
    U->>SD: fread(bin_hdr, 16) - legge l'intestazione della build
    Note over U: Valida il magic 'ESP3' + registra nel log la stringa della variante<br/>(solo avviso, non interrompe in caso di mancata corrispondenza)
    U->>SD: fseek(0, SEEK_END) / ftell - ottiene res_size
    U->>DISP: draw_flashing_screen()
    U->>SNAP: snapshot_check()
    U->>PART: esp_partition_erase_range(res_part, 0, res_part->size)

    loop Ogni chunk di 1024 byte finché written == res_size
        U->>SD: fread(buf, 1, 1024, res_file)
        SD-->>U: read_len byte
        U->>PART: esp_partition_write(res_part, offset, buf, read_len)
        U->>DISP: draw_progress(percent) [a ogni variazione di percent]
        U->>SNAP: snapshot_check()
    end

    U->>SD: fclose(res_file)
    U->>DISP: draw_result(ok, "Done! Rebooting...")
    U->>SNAP: snapshot_check()
    U->>SD: rinomina ui_resources.bin → ui_resources.ok
    U->>SD: sdcard_unmount()
    U->>PART: esp_restart()
```

---

## Protocollo dei file SD

Il modulo definisce un protocollo di rinomina deterministico che funge da marcatore persistente
del risultato, in grado di sopravvivere a qualsiasi riavvio successivo:

```mermaid
stateDiagram-v2
    [*] --> Present : File posizionato sulla scheda SD

    state "esp3dfw.bin presente" as Present
    state "Flash del firmware in corso" as InProgress
    state "esp3dfw.ok - successo" as OK
    state "esp3dfw.bad - errore" as BAD

    Present --> InProgress : action_sd_update chiamata
    InProgress --> OK : Flash riuscita\nrinomina .bin → .ok
    InProgress --> BAD : Flash non riuscita\nrinomina .bin → .bad

    OK --> Present : L'utente rinomina .ok → .bin\n(ripetizione manuale)
    BAD --> Present : L'utente rinomina .bad → .bin\n(ripetizione manuale)
```

La stessa macchina a stati si applica a `ui_resources.bin / .ok / .bad`.

### Nomi di file definiti

```c
#define FW_FILENAME      "/sdcard/esp3dfw.bin"
#define FW_OK_FILENAME   "/sdcard/esp3dfw.ok"
#define FW_BAD_FILENAME  "/sdcard/esp3dfw.bad"

#define RES_FILENAME     "/sdcard/ui_resources.bin"
#define RES_OK_FILENAME  "/sdcard/ui_resources.ok"
#define RES_BAD_FILENAME "/sdcard/ui_resources.bad"
```

### Razionale del protocollo

| Proprietà | Vantaggio |
|---|---|
| **Sicurezza al rientro** | Dopo un riavvio nell'applicazione di fabbrica, il file `.bin` è assente, quindi non si esegue alcun nuovo flash automatico |
| **Visibilità post-mortem** | Un tecnico può controllare la scheda SD per determinare l'esito dell'ultimo flash senza log UART |
| **Nuovo tentativo manuale** | Rinominare `.bad` → `.bin` su un host mette in coda un nuovo tentativo senza ricopiare il binario originale |

---

## Convalida dell'intestazione di build (solo risorse)

`action_sd_update_res` legge i primi 16 byte di `ui_resources.bin` prima
di qualsiasi cancellazione:

```
Offset  Size  Content
0       4     Magic bytes: 'E' 'S' 'P' '3'
4       12    Variant string (null-padded, e.g. "fluidnc_ser")
```

La stringa della variante (scritta da `generate_resources.py` da quando è stata introdotta l'intestazione) codifica la combinazione di tipo di firmware e trasporto. Una discrepanza tra la variante del binario e la configurazione della scheda di destinazione viene registrata come avviso ma **non** interrompe il flash — questo preserva la compatibilità con i binari precedenti che non includono l'intestazione.

> Vedi [`ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) per la specifica completa del formato binario e la pipeline di `generate_resources.py`.

---

## Decisioni di progettazione principali

### Buffer sullo stack fisso di 1024 byte — nessuna allocazione sull'heap

```c
uint8_t buf[1024];
```

Entrambe le funzioni di flash usano un buffer di chunk fisso di 1024 byte allocato sullo stack. Questo
è intenzionale:

- L'app di recupero di fabbrica esegue senza gli stack LVGL, WiFi o BT: l'heap è più grande
  rispetto al firmware di produzione ma resta limitato e potenzialmente frammentato dopo il mount
  della SD.
- Un fallimento di `malloc` a metà del flash lascerebbe la partizione in uno stato parzialmente
  scritto, senza alcun percorso di recupero graduale.
- 1024 byte rientrano nel limite di sicurezza del buffer dello stack valido per tutto il progetto
  (vedi [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).

### API OTA vs scrittura diretta della partizione

| Partizione di destinazione | API usata | Motivo |
|---|---|---|
| `app0` / `app1` | `esp_ota_begin` / `esp_ota_write` / `esp_ota_end` | Le partizioni dell'app necessitano dei metadati di integrità OTA per il tracciamento del rollback di ESP-IDF |
| `ui_resources` | `esp_partition_erase_range` + `esp_partition_write` | Partizione DATA — nessun metadato OTA, la scrittura diretta è corretta e più semplice |

### Integrazione dello snapshot

Quando viene compilato con `ENABLE_SNAPSHOT`, entrambe le funzioni di flash chiamano
`snapshot_check()` in tre punti:

1. Immediatamente dopo `draw_flashing_screen()` — cattura lo stato iniziale della schermata.
2. All'interno del ciclo dei chunk, una volta per ogni variazione della percentuale
   (`s_flash_last_percent` memorizza nella cache l'ultimo valore, così un ridisegno completo dopo
   uno snapshot è coerente con il progresso effettivo al momento dello snapshot).
3. Dopo `draw_result()` — cattura la schermata finale di successo o di errore.

Il flag `s_snap_in_flash` indica al sottosistema di snapshot quale layout dello schermo
ridisegnare durante una cattura (`draw_flashing_screen` + `draw_progress` rispetto a
`draw_menu`).

> Vedi [factory_snapshot.md](factory_snapshot.md) per l'intero meccanismo di snapshot.

---

## Dipendenze

```mermaid
graph LR
    subgraph THIS["factory_update_actions_sd_flash"]
        PSF[probe_sd_files]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
    end

    subgraph SDMOD["factory_sdcard"]
        MOUNT[sdcard_mount]
        UMOUNT[sdcard_unmount]
    end

    subgraph VF["factory_visual_feedback"]
        DFS[draw_flashing_screen]
        DP[draw_progress]
        DR[draw_result]
        DM[draw_menu]
        SS[show_status]
    end

    subgraph SNAP["factory_snapshot (ENABLE_SNAPSHOT)"]
        SC[snapshot_check]
    end

    subgraph IDF["ESP-IDF"]
        OTAAPI["esp_ota_begin / write / end / abort\nesp_ota_set_boot_partition"]
        PAPI["esp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"]
        SYS["esp_restart\nesp_get_free_heap_size"]
    end

    PSF --> MOUNT & UMOUNT
    ASU --> MOUNT & UMOUNT & DFS & DP & DR & DM & SS & SC & OTAAPI & PAPI & SYS
    ASUR --> MOUNT & UMOUNT & DFS & DP & DR & DM & SS & SC & PAPI & SYS
```

---

## Note specifiche della scheda

Le tre funzioni hanno una **logica identica** su tutte le schede. Le differenze tra le
schede si limitano a:

- L'`#include` del driver del display (`st7796.h`, `st7262.h`, `ili9341.h`, ecc.)
- Le costanti di layout (`MENU_START_Y`, `FONT_WIDTH`, `BTN_CIRCLE_R`, ecc.) che
  controllano solo le funzioni di supporto del feedback visivo, non la logica del flash.

Fuori da questo modulo esiste una pre-condizione specifica di una scheda: su
**`esp32s3_8048_touch_lcd_7`** l'espansore IO CH422G deve essere inizializzato e la sua
linea SD_CS (`EXIO3`) deve essere attivata **prima** di qualsiasi chiamata a
`sdcard_mount()`. Questo viene gestito in `app_main` tramite `io_ch422g_configure()`,
che viene eseguito dopo che `touch_init()` inizializza il bus I2C condiviso. Le funzioni
di questo modulo chiamano `sdcard_mount()` direttamente e dipendono dal fatto che tale
inizializzazione sia già avvenuta.

### Schede supportate

| Scheda | Flash del firmware | Flash delle risorse |
|---|---|---|
| `esp32_3248s035c` | ✓ | ✓ |
| `esp32_3248s035r` | ✓ | ✓ |
| `esp32s3_4827s043c` | ✓ | ✓ |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ |
| `esp32s3_8048s043c` | ✓ | ✓ |
| `esp32s3_8048s050c` | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ |
| `esp32s3_hmi43v3` | ✓ | ✓ |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ |
| `pibot_pendant_v1_0` | ✓ | ✓ |

---

## Vincoli di sicurezza del flash

### Autorizzazione di scrittura pericolosa

Il `sdkconfig` dell'app factory deve impostare `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`.
`action_sd_update_res` chiama `esp_partition_erase_range`, che può puntare a indirizzi di
flash che la policy predefinita `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` di ESP-IDF
rifiuterebbe. Questo è intenzionale: l'app factory è uno strumento di recupero
privilegiato con un'autorità esplicita sulla gestione del flash.

### `OTADATA_BACKUP_OFFSET` e confini delle partizioni

Il settore di backup dei dati OTA (scritto da `esp444.cpp` del firmware principale) si
trova nella regione situata sotto la tabella delle partizioni. Il percorso di flash del
firmware non deve sovrapporsi a questa regione. `OTADATA_BACKUP_OFFSET` (0xB000) e
`OTADATA_OFFSET` (0x10000) sono definiti ben sotto la prima partizione dell'applicazione
e vengono mantenuti sincronizzati tra questa app factory e il firmware principale.
Quando si esegue il porting su una nuova scheda, verificare che entrambi i valori restino
validi per il layout di flash di destinazione.

### Log durante il flash

Il log della factory usa la macro `FACTORY_LOGD` di `factory_log.h`. Lo stack SD
(FatFS/SDMMC) viene silenziato tramite `factory_log_silence_sd_stack()`, chiamata in
`app_main`, per ridurre il rumore UART durante la visualizzazione dell'avanzamento del
flash. I valori di debug dell'heap vengono registrati all'ingresso del flash e dopo il
mount SD tramite `esp_get_free_heap_size()` a scopo diagnostico.

> Vedi [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) per la
> convenzione generale di logging. `FACTORY_LOGD` è un adattamento in C puro dello stesso
> pattern usato nel firmware principale.

---

## Documentazione correlata

| Documento | Argomento |
|---|---|
| [factory_app_entry.md](factory_app_entry.md) | Punto di ingresso dell'app factory (`app_main`) — inizializzazione hardware e avvio del menu |
| [factory_update_actions.md](factory_update_actions.md) | Modulo principale — tutte le azioni di aggiornamento insieme |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Ripristino del backup dei dati OTA prima del menu |
| [factory_menu_system.md](factory_menu_system.md) | Disegno del menu, navigazione, indicatori SD |
| [factory_sdcard.md](factory_sdcard.md) | Implementazione del mount / unmount della scheda SD |
| [factory_snapshot.md](factory_snapshot.md) | Cattura dello snapshot dello schermo su SD (funzione di debug) |
| [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Formato binario di `ui_resources` e pipeline di build |
| [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Helper di flash lato host (`flash_factory.py`, `flash_all.py`) |
| [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Vincoli di heap e frammentazione |
