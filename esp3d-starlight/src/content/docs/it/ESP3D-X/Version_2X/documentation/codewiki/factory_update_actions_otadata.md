---
title: "factory_update_actions_otadata"
---

# factory_update_actions_otadata

## Panoramica

Il modulo `factory_update_actions_otadata` implementa il **meccanismo di backup e ripristino della partizione di dati OTA** utilizzato dall'applicazione di recupero factory. Il suo unico punto di ingresso, `restore_otadata_from_backup()`, viene eseguito come **prima operazione** all'interno di `app_main()` — prima dell'inizializzazione del display, prima di qualsiasi driver hardware, prima di qualsiasi altra logica di recupero — per garantire che la selezione della partizione di avvio dell'ESP32 venga ripristinata in modo sicuro anche se l'utente interrompe l'alimentazione immediatamente dopo essere entrato nell'ambiente di recupero.

Questo modulo è il lato ricevente di un protocollo in due parti il cui lato inviante si trova nel gestore dei comandi `esp444.cpp` del firmware principale. I due lati devono utilizzare **indirizzi di flash identici e lo stesso valore magico**; qualsiasi discrepanza salta silenziosamente il ripristino e lascia il dispositivo bloccato sulla partizione factory.

> **Documentazione correlata**
> - Modulo principale: [factory_update_actions.md](factory_update_actions.md) — azioni di flash SD e di avvio della partizione che dipendono da un otadata valido prima di essere eseguite
> - Modulo fratello: [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) — operazioni di flash del firmware/delle risorse SD
> - Modulo fratello: [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) — smistamento delle azioni del menu
> - Controparte del bootloader: [custom_bootloader.md](factory_app.md) — hook del bootloader della pulsantiera pibot che esegue un backup equivalente in una fase ancora precedente
> - Punto di ingresso dell'app factory: [factory_app_entry.md](factory_app_entry.md) — ciclo di vita completo di `app_main()` e ordine di inizializzazione
> - Menu factory: [factory_menu_system.md](factory_menu_system.md) — menu di recupero che viene eseguito dopo questo ripristino
> - Documentazione factory del progetto: `docs/Factory/`

---

## Posizione nell'architettura

```mermaid
graph TD
    FW["Firmware principale\nesp444.cpp - comando ESP444 FACTORY"]
    BACKUP["Backup dell'otadata → 0xB000\nCancellazione dell'otadata → avvio della Factory App"]
    FACTORY_BOOT["Avvio della Factory App\napp_main()"]
    RESTORE["restore_otadata_from_backup()\n← factory_update_actions_otadata"]
    MENU["Menu di recovery\nfactory_menu_system"]
    SD["Azioni di flash SD\nfactory_update_actions_sd_flash"]
    BOOT_ACT["Azione della partizione di boot\nfactory_update_actions_dispatch"]

    FW --> BACKUP
    BACKUP --> FACTORY_BOOT
    FACTORY_BOOT --> RESTORE
    RESTORE --> MENU
    MENU --> SD
    MENU --> BOOT_ACT
```

Il ripristino viene eseguito **in modo sincrono e incondizionato** all'avvio. Se non viene trovato alcun backup (magic non corrispondente o voci tutte a 0xFF), la funzione restituisce `false` e l'applicazione di recovery continua normalmente. Se viene trovato un backup, l'origine di boot OTA originale viene ripristinata prima che si verifichi qualsiasi interazione con l'utente.

---

## Layout del flash

Per comprendere questo modulo è necessario comprendere lo spazio degli indirizzi di flash su cui opera:

```mermaid
block-beta
    columns 1
    A["0x0000 - Bootloader di secondo livello"]
    B["~0x8000 - Fine del bootloader (tipica)"]
    C["0xB000 - ⭐ OTADATA_BACKUP_OFFSET  (settore di backup - 4 KB)"]
    D["0xC000 - Tabella delle partizioni  (CONFIG_PARTITION_TABLE_OFFSET)"]
    E["0xD000 - Partizione NVS  (prima partizione utente)"]
    F["  ..."]
    G["0x10000 - ⭐ OTADATA_OFFSET  (dati OTA - 2 settori da 4 KB)"]
    H["0x12000 - slot OTA app0 / firmware principale"]
```

| Constante | Valore | Scopo |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Partizione dati OTA standard di ESP-IDF (due settori da 4 KB) |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Un settore di flash = 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | Dimensione di una voce di stato OTA (byte) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Settore di backup — tra la fine del bootloader e la tabella delle partizioni |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset della parola magica all'interno del settore di backup |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valore sentinella che conferma la presenza di un backup valido |

### Vincoli di posizionamento

Il settore di backup a `0xB000` soddisfa tutti e quattro i requisiti vincolanti:

1. **Dopo la fine del bootloader** — il bootloader di secondo stage rientra in `0x0000–0x8000` su tutte le schede supportate.
2. **Prima della tabella delle partizioni** — `CONFIG_PARTITION_TABLE_OFFSET = 0xC000` in tutti gli sdkconfig di fabbrica.
3. **Nessuna sovrapposizione con alcuna partizione** — la prima partizione (NVS) inizia a `0xD000`.
4. **Allineato a 4 KB** — `0xB000 % 0x1000 == 0` ✓

> ⚠️ **Quando si esegue il porting su una nuova scheda:** ricalcola `OTADATA_BACKUP_OFFSET` in base al layout di flash di destinazione. Aggiorna **entrambi** `boards/<board>/Factory/main/main.c` e il firmware principale `esp444.cpp` con lo stesso valore. Le due copie devono essere identiche.

---

## Configurazione di build richiesta

Il settore di backup `0xB000` si **sotto la prima partizione registrata**. Il driver di flash di ESP-IDF interrompe le scritture verso questi indirizzi per impostazione predefinita (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). Lo sdkconfig di fabbrica deve consentire questo esplicitamente:

```
CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y
```

Questo è intenzionale: l'applicazione di fabbrica è uno **strumento di recupero privilegiato** che gestisce la flash direttamente al di fuori dei vincoli normali della tabella delle partizioni. Nessuna applicazione del firmware principale di produzione dovrebbe copiare questo schema.

---

## Funzione principale

### `restore_otadata_from_backup()`

**Firma** (identica su tutte le schede):
```c
static bool restore_otadata_from_backup(void);
```

**Restituisce:** `true` se è stato trovato e ripristinato un backup valido; `false` se non era presente un backup o se le voci erano vuote.

**Chiamata da:** `app_main()` — la primissima istruzione, prima del display, dei driver hardware o di qualsiasi altra inizializzazione.

### Flusso dei dati passo per passo

```mermaid
flowchart TD
    START([app_main viene avviata]) --> READ_MAGIC

    READ_MAGIC["esp_flash_read: parola magica\n@ OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET\n= 0xB040"]
    READ_MAGIC --> MAGIC_CHECK{magic == 0xAA55AA55\nÈ lettura OK?}

    MAGIC_CHECK -- "No" --> NO_BACKUP["Log: nessun backup trovato\nreturn false"]
    MAGIC_CHECK -- "Sì" --> READ_ENTRIES

    READ_ENTRIES["esp_flash_read: entry1 (32 byte @ 0xB000)\nesp_flash_read: entry2 (32 byte @ 0xB020)"]
    READ_ENTRIES --> EMPTY_CHECK{Entrambe le voci\nsono tutte 0xFF?}

    EMPTY_CHECK -- "Sì (backup vuoto)" --> SKIP_WRITE["Log: backup vuoto\nsalta la scrittura\ngoto clear_backup"]
    EMPTY_CHECK -- "No (dati validi))" --> ERASE_OTADATA

    ERASE_OTADATA["esp_flash_erase_region: sector 0 @ 0x10000\nesp_flash_erase_region: sector 1 @ 0x11000"]
    ERASE_OTADATA --> WRITE_ENTRIES

    WRITE_ENTRIES["if !entry1_empty: esp_flash_write entry1 → 0x10000\nif !entry2_empty: esp_flash_write entry2 → 0x11000"]
    WRITE_ENTRIES --> CLEAR_BACKUP

    SKIP_WRITE --> CLEAR_BACKUP
    CLEAR_BACKUP["esp_flash_erase_region: sector di backup @ 0xB000\n(guardia di idempotenza - impedisce il doppio ripristino)"]
    CLEAR_BACKUP --> DONE(["return true"])

    NO_BACKUP --> CONTINUE(["app_main continua\nflusso di ripristino normale"])
    DONE --> CONTINUE
```

### Note sull'implementazione

| Proprietà | Dettaglio |
|---|---|
| **Protezione di idempotenza** | Il settore di backup **viene sempre cancellato** dopo un tentativo di ripristino, indipendentemente dal fatto che i dati siano stati scritti o no. Questo impedisce un secondo ripristino se si accede di nuovo all'applicazione di fabbrica senza aver prima scritto un nuovo backup. |
| **Ripristino parziale** | Ogni voce OTA viene scritta singolarmente solo se contiene dati diversi da 0xFF. Le schede con un solo slot OTA (solo `app0`, senza `app1`) avranno `entry2` vuota: viene saltata senza errori. |
| **Nessuna allocazione heap** | Tutti i buffer (`entry1[32]`, `entry2[32]`) sono allocati sullo stack, in coerenza con le regole del progetto sui vincoli di memoria per i target embedded ESP32. |
| **API flash di basso livello** | `esp_flash_read` / `esp_flash_write` / `esp_flash_erase_region` usano `NULL` come handle del chip (chip predefinito) e operano su indirizzi assoluti. Questo bypassa deliberatamente l'API delle partizioni perché `0xB000` si trova all'esterno di tutte le partizioni registrate. |
| **Nessuna propagazione degli errori in scrittura** | I valori di ritorno di cancellazione e scrittura dopo il controllo del magic non vengono verificati. A quel punto nessun display è inizializzato, quindi gli errori non possono essere mostrati. Un errore di scrittura qui è estremamente improbabile su una flash funzionante e verrebbe rilevato implicitamente (il dispositivo non avvierebbe la partizione attesa). |

---

## Protocollo di backup — Sequenza a due firmware

```mermaid
sequenceDiagram
    participant User
    participant MainFW as Firmware principale (esp444.cpp)
    participant Flash
    participant FactoryApp as App di fabbrica (restore_otadata_from_backup)

    User->>MainFW: [ESP444]Ricevuto comando FACTORY
    MainFW->>Flash: Lettura voce otadata 1 @ 0x10000 (32 byte)
    MainFW->>Flash: Lettura voce otadata 2 @ 0x11000 (32 byte)
    MainFW->>Flash: Scrittura voce 1 → 0xB000
    MainFW->>Flash: Scrittura voce 2 → 0xB020
    MainFW->>Flash: Scrittura BACKUP_MAGIC (0xAA55AA55) → 0xB040
    MainFW->>Flash: Cancellazione settori otadata (0x10000, 0x11000)
    MainFW->>Flash: esp_ota_set_boot_partition(factory)
    MainFW->>MainFW: esp_restart()
    Note over Flash: Il dispositivo si riavvia nella partizione di fabbrica

    FactoryApp->>Flash: Lettura magic @ 0xB040
    Flash-->>FactoryApp: 0xAA55AA55 ✓
    FactoryApp->>Flash: Lettura entry1 @ 0xB000, entry2 @ 0xB020
    FactoryApp->>Flash: Cancellazione otadata originale (0x10000, 0x11000)
    FactoryApp->>Flash: Scrittura entry1 → 0x10000
    FactoryApp->>Flash: Scrittura entry2 → 0x11000
    FactoryApp->>Flash: Cancellazione settore di backup @ 0xB000
    Note over FactoryApp: otadata ripristinato allo stato precedente al reset di fabbrica
    FactoryApp->>FactoryApp: Proseguimento → inizializzazione display → menu di recupero
```

**Razionale del design:** ripristinare l'otadata in anticipo significa che se l'utente interrompe l'alimentazione in qualsiasi punto durante la sessione di factory (prima di qualsiasi operazione di flash su SD o di una selezione esplicita della partizione di boot), il dispositivo si riavvierà nella partizione OTA precedentemente attiva. Senza questo ripristino, il dispositivo rimarrebbe intrappolato all'infinito nell'app di factory dopo qualsiasi interruzione di alimentazione.

---

## Relazione con il bootloader personalizzato

Sulla scheda **pibot_pendant_v1_0** esiste un livello aggiuntivo. Il bootloader personalizzato esegue un backup equivalente quando il pulsante fisico BOOT viene tenuto premuto all'accensione, anche prima che qualsiasi applicazione abbia la possibilità di essere eseguita:

```mermaid
graph LR
    BL["Bootloader personalizzato\nhooks.c - backup_and_erase_otadata\nViene eseguito se il pulsante BOOT è tenuto premuto all'accensione"]
    FA["App di fabbrica\nrestore_otadata_from_backup\nViene eseguita sempre all'avvio di app_main"]

    BL -- "scrive il backup in 0xB000\n(stesse costanti, stesso protocollo)" --> FA
    FA -- "ripristina dal backup\ncancella il settore del backup" --> DONE["otadata ripristinata"]
```

- Il percorso del bootloader personalizzato gestisce il caso in cui il **firmware principale non è avviabile** (ad es., dopo un flash OTA fallito): il backup viene scritto in fase di bootloader, prima che venga eseguita qualsiasi app.
- Il ripristino dell'app factory viene comunque chiamato e trova il backup scritto dal bootloader — il protocollo è identico in entrambi i casi.
- Su tutte le altre schede (nessun pulsante fisico / nessun bootloader personalizzato), l'unico percorso di accesso è il comando software `[ESP444]FACTORY`, e il firmware principale scrive il backup.

Vedi [custom_bootloader.md](factory_app.md) per i dettagli completi sugli hook del bootloader.

---

## Integrazione con `app_main()`

L'ordine delle chiamate in `app_main()` è stabilito dal progetto. `restore_otadata_from_backup()` deve rimanere la **prima chiamata**:

```c
void app_main(void)
{
    factory_log_silence_sd_stack();           /* silence noisy SD stack logs */

    /* ① Restore otadata — MUST be first, before any hardware init */
    restore_otadata_from_backup();

    /* ② Display driver + GFX layer */
    st7796_init();          /* board-specific: ili9341_init / ili9485_init / st7262_init / ... */
    st7796_backlight(true);
    gfx_init();

    /* ③ Input devices */
    buttons_init();
    encoder_init();
    touch_init();
    buzzer_init();

    /* ④ Probe SD and build recovery menu */
    probe_sd_files();
    draw_menu();

    /* ⑤ Main input loop */
    while (1) { /* ... encoder / button / touch polling ... */ }
}
```

Se il ripristino fosse rinviato fino dopo l'inizializzazione del display o della scheda SD, un'interruzione di corrente durante quelle fasi lascerebbe otadata in uno stato cancellato (avvio della factory a ogni successivo accensione).

---

## Copertura delle schede

La stessa implementazione di `restore_otadata_from_backup()` (identica a livello di sorgente tra le schede) viene compilata nella partizione factory di ogni scheda supportata. Le costanti del layout del flash sono attualmente condivise tra tutte le schede:

| Scheda | Chip | Display di fabbrica | Bootloader personalizzato |
|---|---|---|---|
| `esp32_2432s028r` | ESP32 | ILI9341 (SPI) | No |
| `esp32_3248s035c` | ESP32 | ST7796 (SPI) | No |
| `esp32_3248s035r` | ESP32 | ST7796 (SPI) | No |
| `esp32s3_4827s043c` | ESP32-S3 | ILI9485 (RGB) | No |
| `esp32s3_8048_touch_lcd_7` | ESP32-S3 | ST7262 (RGB) | No |
| `esp32s3_8048s043c` | ESP32-S3 | ST7262 (RGB) | No |
| `esp32s3_8048s050c` | ESP32-S3 | ST7262 (RGB) | No |
| `esp32s3_8048s070c` | ESP32-S3 | Pannello RGB | No |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 (SPI) | No |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 (i80) | No |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 (i80) | No |
| `pibot_pendant_v1_0` | ESP32-S3 | ILI9341 (SPI) | **Sì** |

---

## Riepilogo della gestione degli errori

| Condizione | Comportamento |
|---|---|
| `esp_flash_read` non riesce a leggere la magic | Registra un avviso, restituisce `false`, prosegue l'applicazione normalmente |
| Magic word non corrispondente (nessun backup) | Registra un messaggio di debug, restituisce `false`, prosegue l'applicazione normalmente |
| Entrambe le voci composte solo da 0xFF (backup vuoto) | Registra un avviso, salta la fase di scrittura, cancella comunque il settore del backup, `goto clear_backup` |
| Una voce composta solo da 0xFF, una valida | Scrive solo la voce non vuota; salta l'altra |
| `esp_flash_erase_region` / `esp_flash_write` non riescono | Valori di ritorno non controllati (il display non è ancora disponibile per mostrare gli errori) |

---

## Checklist di porting

Quando si aggiunge una nuova scheda o si modifica il layout della flash:

- [ ] Ricalcola `OTADATA_BACKUP_OFFSET` — verifica tutti e quattro i vincoli di posizionamento (dopo il bootloader, prima della tabella delle partizioni, nessuna sovrapposizione di partizioni, allineato a 4 KB).
- [ ] Aggiorna `boards/<board>/Factory/main/main.c` con il nuovo offset.
- [ ] Aggiorna `main/core/commands/esp444.cpp` nel firmware principale con lo **stesso** offset.
- [ ] Conferma `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` nel `sdkconfig` di fabbrica della scheda.
- [ ] Se la scheda ha un bootloader personalizzato, aggiorna `boards/<board>/Factory/custom_bootloader/hooks.c` con lo stesso offset.
- [ ] Prova il ciclo completo: firmware principale → `[ESP444]FACTORY` → ciclo di alimentazione a metà sessione → il dispositivo si riavvia nella partizione OTA attiva in origine (non nella partizione di fabbrica).
