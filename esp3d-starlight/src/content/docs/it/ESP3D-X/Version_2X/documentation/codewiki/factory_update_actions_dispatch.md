---
title: "Dispatch delle azioni di aggiornamento di fabbrica"
---

# Dispatch delle azioni di aggiornamento di fabbrica

## Introduzione

Il modulo `factory_update_actions_dispatch` è il **router centrale delle azioni** all'interno
dell'applicazione di recupero di fabbrica. Si trova all'interfaccia tra il sistema di menu/input
e le operazioni di aggiornamento concrete, traducendo la selezione di menu di un utente
in un'azione concreta — oppure commutando la partizione di boot OTA attiva, oppure delegando
alla pipeline di flash della scheda SD.

Gestisce tre responsabilità ben definite:

| Responsabilità | Funzioni |
|---|---|
| Cambio di partizione OTA di basso livello | `boot_partition()` |
| Azione di boot consapevole dell'interfaccia con feedback per l'utente | `action_boot_partition()` |
| Switch di dispatch delle azioni del menu | `execute_selected_action()` |

Il modulo è presente in modo identico in ogni variante di scheda:
`esp32_2432s028r`, `esp32_3248s035c/r`, `esp32s3_4827s043c`,
`esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c/050c/070c`,
`esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`,
e `pibot_pendant_v1_0`.

---

## Panoramica dell'architettura

### Posizione nell'applicazione di fabbrica

```mermaid
graph TD
    subgraph Factory_Application["Applicazione di fabbrica"]
        entry["factory_app_entry<br/>(app_main)"]
        menu["factory_menu_system<br/>(draw_menu, menu_move, menu_select)"]
        input["factory_input_dispatch<br/>(dispatch_button, touch_hint_hit_test)"]

        subgraph update_actions["factory_update_actions"]
            otadata["factory_update_actions_otadata<br/>(restore_otadata_from_backup)"]
            sd_flash["factory_update_actions_sd_flash<br/>(action_sd_update, action_sd_update_res,<br/>probe_sd_files)"]
            dispatch["factory_update_actions_dispatch<br/>(boot_partition, action_boot_partition,<br/>execute_selected_action)"]
        end

        visual["factory_visual_feedback<br/>(draw_progress, draw_result,<br/>draw_flashing_screen)"]
        hw["factory_hardware_drivers<br/>(buttons, encoder, touch, LCD, SD)"]
    end

    entry --> otadata
    entry --> menu
    menu --> input
    input -->|"BTN_3 / touch OK"| dispatch
    dispatch -->|"BOOT_APP0 / APP1"| dispatch
    dispatch -->|"SD_UPDATE_APP0/APP1/RES"| sd_flash
    dispatch --> visual

    style dispatch fill:#1a3a5c,color:#7ec8e3
    style update_actions fill:#0d2135,color:#aaa
```

### Relazione con i moduli fratelli

```mermaid
graph LR
    input["factory_input_dispatch<br/>dispatch_button()"]
    dispatch["factory_update_actions_dispatch<br/><b>execute_selected_action()</b><br/><b>action_boot_partition()</b><br/><b>boot_partition()</b>"]
    otadata["factory_update_actions_otadata<br/>restore_otadata_from_backup()"]
    sd_flash["factory_update_actions_sd_flash<br/>action_sd_update()<br/>action_sd_update_res()<br/>probe_sd_files()"]
    visual["factory_visual_feedback<br/>show_status()<br/>draw_menu()<br/>draw_result()"]
    esp_idf["ESP-IDF OTA API<br/>esp_ota_set_boot_partition()<br/>esp_restart()"]

    input -->|"BTN_3"| dispatch
    otadata -.->|"eseguito prima della dispatch<br/>(all'avvio)"| dispatch
    dispatch -->|"azioni SD"| sd_flash
    dispatch -->|"messaggi di stato"| visual
    dispatch --> esp_idf

    style dispatch fill:#1a3a5c,color:#7ec8e3
```

---

## Componenti

### `boot_partition(label)` — commutazione a basso livello della partizione OTA

**Firma:** `static void boot_partition(const char *label)`

È la primitiva che imposta la partizione di avvio successiva e riavvia
immediatamente. È una **porta a senso unico**: in caso di successo chiama
`esp_restart()` e non ritorna mai. In caso di errore (partizione non trovata,
errore dell'API OTA) registra l'errore e ritorna al chiamante, così che
l'interfaccia possa mostrare un messaggio di errore.

```c
static void boot_partition(const char *label)
{
    const esp_partition_t *part = esp_partition_find_first(
        ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_ANY, label);

    if (!part) {
        ESP_LOGE(TAG, "Partition '%s' not found", label);
        return;
    }

    esp_err_t err = esp_ota_set_boot_partition(part);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to set boot partition: %s", esp_err_to_name(err));
        return;
    }

    FACTORY_LOGD(TAG, "Boot partition set to '%s', rebooting...", label);
    esp_restart();
}
```

**Prerequisito:** il settore otadata deve essere stato ripristinato da
`restore_otadata_from_backup()` (vedi [factory_update_actions_otadata.md](factory_update_actions_otadata.md))
prima che questa funzione venga chiamata. Senza un otadata valido, `esp_ota_set_boot_partition()`
può segnare silenziosamente lo slot sbagliato o corrompere la catena di avvio.

**Etichette di partizione utilizzate:**

| Etichetta | Slot | Disponibilità |
|---|---|---|
| `"app0"` | Slot OTA primario | Sempre presente |
| `"app1"` | Slot OTA secondario | Solo schede da 8 MB |

---

### `action_boot_partition(label)` — Wrapper di boot che tiene conto dell'interfaccia

**Firma:** `static void action_boot_partition(const char *label)`

Avvolge `boot_partition()` con un feedback visibile all'utente: mostra un messaggio
di stato ciano, attende 500 ms perché l'utente possa leggerlo, quindi delega a
`boot_partition()`. Se la chiamata ritorna (percorso di errore), il menu viene
ridisegnato e viene mostrato un messaggio di errore rosso.

```
show_status("Booting <label>...", CYAN)
       │
  vTaskDelay(500 ms)
       │
  boot_partition(label)
       │
  success ──→ [esp_restart — never returns]
  failure ──→ draw_menu() → show_status("<label> not found!", RED)
```

Questa è l'unica azione di boot esposta a `execute_selected_action()`; la primitiva
`boot_partition()` non viene mai chiamata direttamente dal livello di dispatch.

---

### `execute_selected_action()` — Switch di dispatch centrale

**Firma:** `static void execute_selected_action(void)`

Legge `menu_items[menu_selected].action` (un valore enum `menu_action_t` creato
all'avvio da `app_main`) e instrada verso l'handler corretto.

```c
static void execute_selected_action(void)
{
    switch (menu_items[menu_selected].action) {
        case MENU_ACTION_BOOT_APP0:      action_boot_partition("app0"); break;
        case MENU_ACTION_BOOT_APP1:      action_boot_partition("app1"); break;
        case MENU_ACTION_SD_UPDATE_APP0: action_sd_update("app0");      break;
        case MENU_ACTION_SD_UPDATE_APP1: action_sd_update("app1");      break;
        case MENU_ACTION_SD_UPDATE_RES:  action_sd_update_res();        break;
    }
}
```

`action_sd_update()` e `action_sd_update_res()` sono definite in
[factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md).

#### Enum `menu_action_t`

Definito in modo identico nel `main.c` di ogni scheda:

| Valore | Significato | Gestito da |
|---|---|---|
| `MENU_ACTION_BOOT_APP0` | Riavvio in `app0` | `action_boot_partition("app0")` |
| `MENU_ACTION_BOOT_APP1` | Riavvio in `app1` | `action_boot_partition("app1")` |
| `MENU_ACTION_SD_UPDATE_APP0` | Flash di `esp3dfw.bin` → `app0` | `action_sd_update("app0")` |
| `MENU_ACTION_SD_UPDATE_APP1` | Flash di `esp3dfw.bin` → `app1` | `action_sd_update("app1")` |
| `MENU_ACTION_SD_UPDATE_RES` | Flash di `ui_resources.bin` → partizione `ui_resources` | `action_sd_update_res()` |

Le voci per `app1` e il relativo aggiornamento SD vengono aggiunte a `menu_items[]`
solo quando una partizione `app1` viene rilevata all'avvio tramite `esp_partition_find_first()`.
Sulle schede da 4 MB lo switch non raggiunge mai questi due casi.

---

## Flusso dei dati

### Flusso dell'azione di boot

```mermaid
sequenceDiagram
    participant Input as factory_input_dispatch<br/>(dispatch_button)
    participant Dispatch as factory_update_actions_dispatch<br/>(execute_selected_action)
    participant Action as action_boot_partition
    participant Prim as boot_partition
    participant OTA as ESP-IDF OTA API
    participant Visual as factory_visual_feedback<br/>(show_status / draw_menu)

    Input->>Dispatch: execute_selected_action()
    Dispatch->>Action: action_boot_partition("app0" | "app1")
    Action->>Visual: show_status("Booting ...", CYAN)
    Action->>Action: vTaskDelay(500 ms)
    Action->>Prim: boot_partition("app0" | "app1")
    Prim->>OTA: esp_partition_find_first()
    alt Partizione trovata
        Prim->>OTA: esp_ota_set_boot_partition()
        Prim->>OTA: esp_restart()
        Note over Prim,OTA: Il sistema si riavvia - nessun ritorno
    else Partizione non trovata o errore OTA
        Prim-->>Action: return (fallimento)
        Action->>Visual: draw_menu()
        Action->>Visual: show_status("... not found!", RED)
    end
```

### Flusso delle azioni di aggiornamento SD

```mermaid
sequenceDiagram
    participant Input as factory_input_dispatch
    participant Dispatch as factory_update_actions_dispatch<br/>(execute_selected_action)
    participant SdFlash as factory_update_actions_sd_flash<br/>(action_sd_update / action_sd_update_res)

    Input->>Dispatch: execute_selected_action()
    Dispatch->>SdFlash: action_sd_update("app0" | "app1")<br/>OPPURE action_sd_update_res()
    Note over SdFlash: Pipeline completa del flash SD<br/>Vedi factory_update_actions_sd_flash.md
```

---

## Flusso del processo — Ciclo di vita completo del menu di ripristino

```mermaid
flowchart TD
    A([app_main viene avviato]) --> B[restore_otadata_from_backup]
    B --> C[inizializzazione hardware / LCD / touch]
    C --> D[rilevamento partizioni / creazione di menu_items]
    D --> E[probe_sd_files]
    E --> F[draw_menu]
    F --> G{Ciclo eventi}

    G -->|evento encoder / pulsante / touch| H{dispatch_button}
    H -->|BTN_1 Su| I[menu_move -1]
    H -->|BTN_2 Giù| J[menu_move +1]
    H -->|BTN_3 OK| K["execute_selected_action()"]
    I --> G
    J --> G

    K --> L{menu_action_t}
    L -->|BOOT_APP0| M["action_boot_partition('app0')"]
    L -->|BOOT_APP1| N["action_boot_partition('app1')"]
    L -->|SD_UPDATE_APP0| O["action_sd_update('app0')"]
    L -->|SD_UPDATE_APP1| P["action_sd_update('app1')"]
    L -->|SD_UPDATE_RES| Q[action_sd_update_res]

    M -->|successo| R([esp_restart])
    M -->|fallimento| G
    N -->|successo| R
    N -->|fallimento| G
    O -->|successo| R
    O -->|fallimento| G
    P -->|successo| R
    P -->|fallimento| G
    Q -->|successo| R
    Q -->|fallimento| G

    style K fill:#1a3a5c,color:#7ec8e3
    style M fill:#1a4a2a,color:#90ee90
    style N fill:#1a4a2a,color:#90ee90
    style O fill:#2a2a00,color:#ffd700
    style P fill:#2a2a00,color:#ffd700
    style Q fill:#2a0000,color:#ff8080
    style R fill:#4a0000,color:#ff6060
```

---

## Varianti di scheda

La logica di dispatch e l'enum `menu_action_t` sono **identiche** su ogni
scheda supportata. Le differenze sono specifiche della scheda e localizzate
altrove:

| Aspetto | Cosa differisce | Gestito da |
|---|---|---|
| Driver LCD | `st7796_init()` / `st7262_init()` / `ili9341_init()` | [factory_hardware_drivers](factory_app.md) |
| Calcolo delle colonne per il hit-test touch | Le schede con canvas largo usano i punti medi del centro delle icone invece dei terzi dello schermo | [factory_input_dispatch](factory_input_dispatch.md) |
| Attivazione del ripristino | Hook del bootloader (pibot) rispetto al comando software `[ESP444]FACTORY` (tutte le altre) | [custom_bootloader](factory_app.md) |
| Disponibilità di `app1` | Voci del menu aggiunte condizionalmente all'avvio in base al rilevamento della partizione | `factory_app_entry` (`app_main`) |

Tutte le schede applicano lo stesso `OTADATA_BACKUP_OFFSET = 0xB000` e
`BACKUP_MAGIC = 0xAA55AA55`. Questi valori **devono** corrispondere esattamente
a quelli di `esp444.cpp` del firmware principale.

---

## Dipendenze

### Interne (stessa Factory Application)

| Modulo | Ruolo |
|---|---|
| [factory_update_actions_otadata](factory_update_actions_otadata.md) | Ripristina otadata prima che venga eseguita qualsiasi azione di boot |
| [factory_update_actions_sd_flash](factory_update_actions_sd_flash.md) | Implementa `action_sd_update()` e `action_sd_update_res()` — l'intera pipeline di flash SD |
| [factory_input_dispatch](factory_input_dispatch.md) | Chiama `execute_selected_action()` quando BTN_3 / OK touch viene attivato |
| [factory_menu_system](factory_menu_system.md) | Fornisce `menu_items[]`, `menu_selected`, `draw_menu()`, `show_status()`, `clear_status()` |
| [factory_visual_feedback](factory_visual_feedback.md) | `draw_flashing_screen()`, `draw_progress()`, `draw_result()` usate dalle azioni di flash SD |

### Esterne (ESP-IDF)

| API | Scopo |
|---|---|
| `esp_partition_find_first()` | Individua una partizione OTA tramite etichetta |
| `esp_ota_set_boot_partition()` | Scrive la destinazione del boot successivo in otadata |
| `esp_restart()` | Provoca un riavvio immediato del sistema |
| `esp_ota_get_boot_partition()` | Interroga lo slot OTA attualmente attivo (usato da `get_active_ota_label()` per l'intestazione del menu) |

---

## Decisioni di design principali

**`boot_partition()` è irreversibile per progetto.**
In caso di successo riavvia immediatamente. Il wrapper che gestisce l'interfaccia
`action_boot_partition()` gestisce il percorso di errore, così che `boot_partition()`
restii minimale e libero delle logiche dell'interfaccia. Qualsiasi chiamante che
necessita di un comportamento di fallback deve verificare se `boot_partition()`
è tornato.

**`execute_selected_action()` non possiede alcuno stato.**
Legge solo `menu_items[menu_selected].action` ed esegue il dispatch. Tutto lo stato
del flash SD (handle dei file, handle OTA, contatori di byte, avanzamento) risiede
in `factory_update_actions_sd_flash`. Tutto lo stato del cursore del menu risiede in
`factory_menu_system`. Questo mantiene il livello di dispatch sottile e facile da verificare.

**Le voci `app1` vengono omesse a runtime, non a tempo di compilazione.**
Il flag `has_app1` viene impostato sondando la tabella delle partizioni all'avvio.
Un singolo binario del firmware funziona correttamente sia sulle varianti di flash
da 4 MB (solo app0) sia da 8 MB (app0 + app1), senza bisogno di build separate o di
protezioni `#ifdef` nello switch del dispatch.

**Otadata deve essere ripristinato prima che questo modulo venga eseguito.**
`restore_otadata_from_backup()` viene chiamato come primissima istruzione in
`app_main`, prima dell'inizializzazione dell'hardware. Se questo passaggio viene
saltato, `esp_ota_set_boot_partition()` scriverebbe in un settore otadata obsoleto o
cancellato, lasciando il dispositivo incapace di avviarsi correttamente al termine
del recupero.

**`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` è richiesto nello sdkconfig di factory.**
Il backup di otadata in `0xB000` si trova sotto la prima partizione. ESP-IDF
interrompe le scritture sul flash in quell'intervallo per impostazione predefinita
(`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). Le scritture pericolose sono abilitate
intenzionalmente: l'applicazione di factory è uno strumento di recupero privilegiato
con accesso diretto al flash, non un'applicazione normale in user space.

---

## Documentazione correlata

- [factory_update_actions.md](factory_update_actions.md) — modulo principale: tutti i sotto-moduli delle azioni di aggiornamento insieme
- [factory_update_actions_otadata.md](factory_update_actions_otadata.md) — meccanismo di backup/ripristino di otadata
- [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) — pipeline di flash OTA su scheda SD
- [factory_input_dispatch.md](factory_input_dispatch.md) — instradamento degli eventi di pulsante/encoder/touch che chiama `execute_selected_action()`
- [factory_menu_system.md](factory_menu_system.md) — rendering del menu, navigazione e l'array `menu_items[]`
- [factory_visual_feedback.md](factory_visual_feedback.md) — barra di avanzamento, visualizzazione del risultato e overlay di flash dello schermo
- [factory_app_entry.md](factory_app_entry.md) — `app_main`: inizializzazione dell'hardware, rilevamento delle partizioni e costruzione del menu
