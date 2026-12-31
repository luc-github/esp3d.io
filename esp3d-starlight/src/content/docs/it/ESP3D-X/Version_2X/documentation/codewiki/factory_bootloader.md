---
title: "Modulo del bootloader di fabbrica"
---

# Modulo del bootloader di fabbrica

## Introduzione

Il modulo `factory_bootloader` implementa hook personalizzati del bootloader di secondo stage di ESP-IDF che rendono possibile la **modalità di ripristino di fabbrica attivata dall'hardware** su tutte le varianti di scheda supportate. Quando si tiene premuto un pulsante di ripristino dedicato durante l'accensione, il bootloader esegue in modo trasparente il backup dei metadati di selezione della partizione OTA (`otadata`), li cancella per forzare l'avvio successivo nell'applicazione di fabbrica ed emette un reset software: tutto prima che l'applicazione utente venga mai eseguita.

L'[applicazione di fabbrica](factory_app.md) ripristina quindi l'`otadata` salvata durante la propria fase di avvio, garantendo che uno spegnimento effettuato dal menu di ripristino restituisca il dispositivo al firmware OTA corretto al successivo avvio normale.

Questo modulo è il punto di ingresso del sistema di ripristino di fabbrica. Lavora in sinergia con:
- **[factory_app](factory_app.md)** — l'interfaccia utente di ripristino (flash del firmware, selezione della partizione, aggiornamento da SD)
- **[factory_tools](factory_tools.md)** — script di flash che distribuiscono il pacchetto completo del firmware di fabbrica
- **[build_system](tools_build_scripts.md)** — pipeline di build per variante di scheda

---

## Architettura di avvio del sistema

```mermaid
graph TB
    subgraph "Accensione / Reset"
        ROM[Bootloader ROM]
    end

    ROM --> BL["Bootloader di secondo stage ESP-IDF\n(hook personalizzati collegati)"]

    BL --> BEFORE["bootloader_before_init()\n- riservato, attualmente nessuna azione"]
    BEFORE --> AFTER["bootloader_after_init()\n- rilevazione del trigger di recovery"]

    AFTER -- "Pulsante NON tenuto premuto" --> READ_OTA["Lettura dell'otadata\nSelezione della partizione OTA"]
    READ_OTA --> OTA_APP["Applicazione OTA normale\n(app0 / app1)"]

    AFTER -- "Pulsante tenuto premuto\n→ backup + cancellazione dell'otadata\n→ reset software" --> BL2["Il bootloader viene rieseguito\notadata vuota → seleziona factory"]
    BL2 --> FACTORY["Applicazione factory\n(partizione factory)"]

    FACTORY --> RESTORE["restore_otadata_from_backup()\n- prima chiamata in app_main"]
    RESTORE --> MENU["Menu di recupero\n(flash / boot / aggiornamento SD)"]
    MENU -- "L'utente seleziona l'avvio OTA" --> OTA_APP

    style ROM fill:#555,color:#fff
    style BL fill:#2a5298,color:#fff
    style BL2 fill:#2a5298,color:#fff
    style FACTORY fill:#8b4513,color:#fff
    style OTA_APP fill:#1a6e1a,color:#fff
```

> **Concetto chiave:** Il bootloader e l'app factory cooperano tramite un singolo settore flash condiviso (il settore di backup). Il bootloader ci scrive; l'app factory lo legge e lo pulisce. Non sono coinvolti IPC o RAM condivisa — solo flash.

---

## Struttura del modulo

Ogni scheda fornisce gli hook del bootloader in due percorsi paralleli all'interno del proprio albero `Factory/`:

```
boards/<BOARD>/Factory/
├── bootloader_components/
│   └── custom_bootloader/
│       └── hooks.c          ← ESP-IDF bootloader component integration point
└── custom_bootloader/
    └── hooks.c              ← Source-directory copy (used by some build configurations)
```

Entrambi i file sono funzionalmente identici per una data scheda. Il percorso `bootloader_components/` è il percorso di integrazione canonico: ESP-IDF rileva e collega automaticamente qualsiasi componente collocato lì durante la build del bootloader.

### Schede con questo modulo

| Scheda | Tag del modulo | Pulsante di recovery | Feedback del buzzer |
|---|---|---|---|
| `ESP32_S3_WROOM_CAM` | `factory_bootloader` (questo modulo) | GPIO0 (pulsante BOOT) | No |
| `pibot_pendant_v1_0` | `pibot_pendant_v1_0_bootloader` | BTN3 | Sì |

> Tutte le altre schede del progetto (esp32_3248s035c, esp32s3_8048s043c, ecc.) condividono lo stesso meccanismo di recovery ma lo implementano solo nella [factory_app](factory_app.md); non distribuiscono un componente bootloader personalizzato. Il modulo del bootloader è specifico della scheda e viene compilato separatamente dal firmware principale.

---

## Architettura dei componenti

```mermaid
graph LR
    subgraph "hooks.c - bootloader personalizzato"
        BHI["bootloader_hooks_include()"]
        BBI["bootloader_before_init()"]
        BAI["bootloader_after_init()"]
        IBP["is_button_pressed()"]
        BAE["backup_and_erase_otadata()"]
    end

    subgraph "ESP-IDF ROM / HAL - solo contesto del bootloader"
        GPIO["gpio_ll_*\nesp_rom_gpio_*"]
        FLASH["esp_rom_spiflash_*"]
        SYS["esp_rom_delay_us()\nesp_rom_software_reset_system()"]
        LOG["ESP_LOGx()"]
    end

    subgraph "Solo variante PiBot Pendant v1.0"
        BZT["buzzer_tone()"]
        BSH["beep_short()"]
        BCF["beep_confirm()"]
        BER["beep_error()"]
    end

    BHI -. "linker symbol\nkeeps component linked" .-> BAI
    BAI --> IBP
    IBP --> GPIO
    BAI --> BAE
    BAI --> SYS
    BAE --> FLASH
    BAE --> LOG
    BAI --> BSH
    BAI --> BCF
    BAE --> BER
    BSH --> BZT
    BCF --> BZT
    BZT --> GPIO
```

> **Vincoli di contesto del bootloader:** gli hook personalizzati vengono eseguiti all'interno del bootloader di secondo stage di ESP-IDF. Nessun FreeRTOS, nessun allocatore di heap, nessun driver periferiche: sono disponibili solo le funzioni ROM e le API GPIO / SPI-flash a livello di registro HAL.

---

## Flusso di innesco del recupero

```mermaid
flowchart TD
    START([bootloader_after_init chiamato]) --> INIT_GPIO["Configure recovery button GPIO:\n pad select · input enable · pull-up enable\n→ 100 ms stabilization delay"]

    INIT_GPIO --> INIT_BUZ{Variante PiBot?}
    INIT_BUZ -- Sì --> EN_BUZ["gpio_ll_output_enable\nBUZZER_PIN"]
    INIT_BUZ -- No --> CHECK
    EN_BUZ --> CHECK

    CHECK{"is_button_pressed()?\n5 samples × 5 ms\n≥ 3 of 5 LOW = pressed"}
    CHECK -- "Non premuto" --> NORMAL([Return - il boot normale prosegue])
    CHECK -- "Premuto" --> BEEP1{PiBot?}
    BEEP1 -- Sì --> SH["beep_short()\nshort acknowledgement tone"]
    BEEP1 -- No --> WAIT
    SH --> WAIT

    WAIT["Poll button release\n10 ms intervals, max 5 seconds"]
    WAIT --> TO{"Timeout?"}
    TO -- "≥ 5 s ancora premuto" --> ABORT([Interrompi - ritorna al boot normale])
    TO -- "Rilasciato entro 5 s" --> DELAY1["Ritardo di 100 ms"]

    DELAY1 --> BACKUP["backup_and_erase_otadata()"]
    BACKUP --> SUCCESS{Successo?}
    SUCCESS -- "Errore in qualsiasi passaggio" --> ERR_BEEP{PiBot?}
    ERR_BEEP -- Sì --> BEEP_ERR["beep_error()\nerror tone"]
    ERR_BEEP -- No --> RETURN_ERR([Ritorno - avvio normale])
    BEEP_ERR --> RETURN_ERR

    SUCCESS -- OK --> BEEP2{PiBot?}
    BEEP2 -- Sì --> CF["beep_confirm()\n2700 Hz → 3200 Hz a due toni"]
    BEEP2 -- No --> DELAY2
    CF --> DELAY2["Ritardo di 200 ms"]
    DELAY2 --> RESET["esp_rom_software_reset_system()"]
    RESET --> REBOOT([Riavvio - il bootloader seleziona factory])
```

### Algoritmo di debounce del pulsante

`is_button_pressed()` effettua cinque letture GPIO distanziate di 5 ms e restituisce `true` solo se almeno tre di esse leggono LOW. Questa finestra di 25 ms filtra il rumore elettrico sulla linea di ingresso senza richiedere circuiti hardware di debounce.

```c
static bool is_button_pressed(int pin) {
    int pressed_count = 0;
    for (int i = 0; i < 5; i++) {
        if (gpio_ll_get_level(&GPIO, pin) == 0) { pressed_count++; }
        esp_rom_delay_us(5000);
    }
    return pressed_count >= 3;  // majority vote
}
```

---

## Layout della memoria flash e strategia di backup

```mermaid
graph TD
    A["<b>0x0000 - 0x8FFF</b><br/>Bootloader - ROM + secondo stage<br/><i>Hook personalizzati collegati qui</i>"]
    B["<b>0x8000</b><br/>Tabella delle partizioni"]
    C["<b>0x9000 - 0xCFFF</b><br/>NVS - NVS dell'applicazione principale"]
    D["<b>0xD000 - 0xEFFF</b><br/>Area di backup NVS - settori A &amp; B"]
    E["<b>⭐ 0xF000 - 0xFFFF  ← SETTORE DI BACKUP</b><br/>[entry1 32B] [entry2 32B] [magic 4B] [0xFF resto]<br/><i>Scritto dal bootloader, cancellato dall'app factory</i>"]
    F["<b>0x10000 - 0x11FFF  ← otadata  (2 × 4 KB)</b><br/>Annullato dal bootloader → forza la selezione della partizione factory"]
    G["<b>partizione factory</b><br/>Applicazione di recupero"]
    H["<b>ota_0  (app0)</b><br/>Firmware normale"]
    I["<b>ota_1  (app1)</b><br/>Firmware alternativo - se presente"]

    A --> B --> C --> D --> E --> F --> G --> H --> I

    style A fill:#444,color:#fff
    style B fill:#444,color:#fff
    style E fill:#7a4800,color:#fff
    style F fill:#1a4a1a,color:#fff
    style G fill:#1a1a7a,color:#fff
```

### Layout del settore di backup (a `0xF000`)

| Offset | Dimensione | Contenuto |
|--------|------|---------|
| `0x000` | 32 B | voce `otadata` 1 — copia del settore 1 |
| `0x020` | 32 B | voce `otadata` 2 — copia del settore 2 |
| `0x040` | 4 B  | parola magica `0xAA55AA55` — marcatore di backup valido |
| `0x044` | resto | `0xFF` — cancellato, non utilizzato |

La parola magica è il sentinella controllato dall'app di fabbrica all'avvio. Se è assente o errata, non viene tentato alcun ripristino e l'app di fabbrica viene eseguita normalmente (ad esempio, l'utente l'ha avviata tramite un comando di avvio della partizione anziché attraverso l'innesco del recupero).

---

## Ciclo di backup e ripristino dei dati OTA

```mermaid
sequenceDiagram
    participant User as Utente
    participant BL as Bootloader personalizzato
    participant Flash as SPI Flash
    participant FA as App di fabbrica
    participant OTA as Applicazione OTA

    Note over User,OTA: Fase 1 - Recovery attivato (tasto premuto all'accensione)

    User->>BL: Tieni premuto il tasto di recovery all'accensione
    BL->>Flash: Leggi otadata[0x10000] → entry1 (32 B)
    BL->>Flash: Leggi otadata[0x11000] → entry2 (32 B)
    BL->>Flash: Cancella il settore di backup [0xF000]
    BL->>Flash: Scrivi [entry1 | entry2 | 0xAA55AA55] in 0xF000
    BL->>Flash: Cancella il settore otadata 1 [0x10000]
    BL->>Flash: Cancellazione del settore otadata 2 [0x11000]
    BL->>BL: esp_rom_software_reset_system()

    Note over BL,Flash: Il bootloader viene rieseguito - otadata vuoto → seleziona la partizione Factory

    BL->>FA: Avvio dell'applicazione Factory

    Note over User,OTA: Fase 2 - Avvio dell'app Factory (ripristino prima di qualsiasi interfaccia)

    FA->>Flash: Lettura del magic in 0xF040
    Flash-->>FA: 0xAA55AA55 → backup valido confermato
    FA->>Flash: Lettura di entry1 da 0xF000 (32 B)
    FA->>Flash: Lettura di entry2 da 0xF020 (32 B)
    FA->>Flash: Cancellazione del settore otadata 1 [0x10000]
    FA->>Flash: Cancellazione del settore otadata 2 [0x11000]
    FA->>Flash: Scrittura di entry1 → 0x10000
    FA->>Flash: Scrittura di entry2 → 0x11000
    FA->>Flash: Cancella settore di backup [0xF000]  ← azzera il marcatore

    Note over User,OTA: Fase 3 - Interazione con il menu di recupero

    FA->>User: Mostra il menu di recupero
    alt L'utente flasha il nuovo firmware tramite scheda SD
        User->>FA: Seleziona "SD → app0" / "SD → app1"
        FA->>Flash: Scrive il nuovo firmware nella partizione OTA
    else L'utente seleziona una partizione da avviare
        User->>FA: Seleziona "Boot app0" / "Boot app1"
    end
    FA->>OTA: esp_restart() → il bootloader legge l'otadata ripristinato → avvia l'app OTA corretta

    Note over Flash: Settore di backup cancellato - nessun ripristino spurio alla successiva accensione
```

---

## Riferimento delle funzioni

### `bootloader_hooks_include()`

```c
void bootloader_hooks_include(void);
```

Funzione vuota il cui unico scopo è impedire che il linker scarti il componente bootloader personalizzato. Il passaggio di link del bootloader di ESP-IDF elimina silenziosamente i file oggetto privi di simboli referenziati. Questa funzione è dichiarata `extern` nell'header degli hook del bootloader di ESP-IDF; riferirla per nome porta l'intera unità di traduzione nel link.

---

### `bootloader_before_init()`

```c
void bootloader_before_init(void);
```

Chiamata dal bootloader di secondo stadio di ESP-IDF **prima** di qualsiasi inizializzazione delle periferiche hardware. Attualmente è un no-op, riservata a usi futuri come la configurazione anticipata del clock o la sequenza di accensione delle linee di alimentazione.

---

### `bootloader_after_init()`

```c
void bootloader_after_init(void);
```

Chiamata dal bootloader **dopo** il completamento dell'inizializzazione hardware standard. È il punto di ingresso principale del trigger di recupero. Passi:

1. Configura il GPIO del pulsante di recupero come ingresso con pull-up interno.
2. Facoltativamente abilita l'uscita GPIO del buzzer (solo variante PiBot).
3. Attende 100 ms affinché la tensione del pull-up si stabilizzi.
4. Campiona il pulsante con `is_button_pressed()`.
5. Se non premuto → restituisce immediatamente (continua il percorso di boot normale).
6. Se premuto → attende il rilascio (max 5 s), quindi chiama `backup_and_erase_otadata()` ed esegue `esp_rom_software_reset_system()`.

---

### `is_button_pressed(pin)`

```c
static bool is_button_pressed(int pin);           // ESP32-S3-WROOM-CAM variant
static bool is_button_pressed(gpio_num_t pin);    // PiBot Pendant v1.0 variant
```

Restituisce `true` se il pin GPIO indicato legge LOW in almeno 3 dei 5 campioni raccolti a 5 ms di distanza. Logica del pulsante attivo-LOW; il GPIO deve essere configurato come input con pull-up prima della chiamata.

---

### `backup_and_erase_otadata()`

```c
static void backup_and_erase_otadata(void);
```

Routine principale di manipolazione del flash che usa le API ROM SPI-flash (disponibili nel contesto del bootloader). Operazioni eseguite in ordine:

| Passo | API ROM | Indirizzo flash |
|------|---------|---------------|
| Lettura della voce 1 di `otadata` | `esp_rom_spiflash_read` | `0x10000` (32 B) |
| Lettura della voce 2 di `otadata` | `esp_rom_spiflash_read` | `0x11000` (32 B) |
| Cancellazione del settore di backup | `esp_rom_spiflash_erase_sector` | settore `0xF` → `0xF000` |
| Scrittura del backup + magic | `esp_rom_spiflash_write` | `0xF000` (4096 B) |
| Cancellazione del settore 1 di `otadata` | `esp_rom_spiflash_erase_sector` | settore `0x10` → `0x10000` |
| Cancellazione del settore 2 di `otadata` | `esp_rom_spiflash_erase_sector` | settore `0x11` → `0x11000` |

Ogni passaggio viene verificato in modo indipendente. In caso di errore la funzione registra l'errore ed (su PiBot) emette `beep_error()`, quindi termina anticipatamente, lasciando `otadata` intatto e consentendo un normale avvio pulito.

---

### PiBot Pendant v1.0 — helper del buzzer

Queste funzioni esistono solo nella variante `pibot_pendant_v1_0_bootloader`. Usano bit-banging GPIO diretto — nessun timer hardware, nessuna periferica PWM — il che è compatibile con l'ambiente di esecuzione del bootloader.

#### `buzzer_tone(frequency, duration_ms)`

```c
static void buzzer_tone(uint32_t frequency, uint32_t duration_ms);
```

Genera un'onda quadra su `BUZZER_PIN` alternando il GPIO alla frequenza richiesta per la durata richiesta. Semiperiodo = `1 000 000 / (2 × frequency)` µs. Temporizzazione tramite `esp_rom_delay_us()`.

#### `beep_short()`

Un unico tono breve riprodotto quando la pressione del pulsante di ripristino viene confermata per la prima volta. Fornisce all'utente un'immediata conferma uditiva che il gesto è stato riconosciuto.

#### `beep_confirm()`

Sequenza ascendente a due toni — 2700 Hz poi 3200 Hz con una pausa di 100 ms — riprodotto dopo che `otadata` è stato salvato in backup e cancellato correttamente. Segnala che la sequenza di reset di fabbrica è stata avviata definitivamente.

#### `beep_error()`

Tono di errore riprodotto in caso di qualsiasi errore di lettura/scrittura della flash all'interno di `backup_and_erase_otadata()`. Segnala che la sequenza di ripristino non ha potuto completarsi e che il sistema tornerà a un avvio normale.

---

## Confronto tra le varianti di scheda

| Proprietà | `ESP32_S3_WROOM_CAM` | `pibot_pendant_v1_0` |
|---|---|---|
| Tag del modulo | `factory_bootloader` | `pibot_pendant_v1_0_bootloader` |
| Pulsante di ripristino | GPIO0 (BOOT, attivo LOW) | BTN3 (GPIO, attivo LOW) |
| Buzzer | Nessuno | Sì — bit-bang GPIO |
| Beep alla pressione del pulsante | — | `beep_short()` |
| Beep al backup riuscito | — | `beep_confirm()` |
| Beep in caso di errore flash | — | `beep_error()` |
| Display durante il ripristino | Nessuno (scheda senza display) | ILI9341 (tramite app di fabbrica) |
| CSV delle partizioni | `partitions_16mb.csv` | CSV specifico della scheda |

---

## Costanti di configurazione

Definite in `hooks.c` di ciascuna scheda. **Devono** restare sincronizzate con il CSV della tabella delle partizioni della scheda.

| Costante | Valore | Descrizione |
|---|---|---|
| `FLASH_SECTOR_SIZE` | `0x1000` | Unità di cancellazione della flash — 4096 B |
| `BOOT_BUTTON_PIN` | `0` (WROOM-CAM) | Pin GPIO per il trigger di ripristino |
| `OTADATA_OFFSET` | `0x10000` | Indirizzo iniziale della partizione `otadata` |
| `OTADATA_SECTOR_1` | `0x10` | Indice del settore flash — voce `otadata` 1 |
| `OTADATA_SECTOR_2` | `0x11` | Indice del settore flash — voce `otadata` 2 |
| `OTADATA_BACKUP_OFFSET` | `0xF000` | Indirizzo iniziale del settore di backup |
| `OTADATA_BACKUP_SECTOR` | `0xF` | Indice del settore flash — backup |
| `OTADATA_ENTRY_SIZE` | `32` | Dimensione di una voce `otadata` in byte |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset della parola magica all'interno del settore di backup |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valore sentinella di backup valido |
| `RELEASE_TIMEOUT_US` | `5 000 000` | Attesa massima del rilascio del pulsante (5 s) |
| `POLL_INTERVAL_US` | `10 000` | Periodo di polling del pulsante (10 ms) |

---

## Integrazione — Aggiunta di una nuova scheda

Per aggiungere il ripristino del bootloader di fabbrica a una nuova scheda:

1. **Creare la directory del componente:**
   ```
   boards/<NEW_BOARD>/Factory/bootloader_components/custom_bootloader/
   ```

2. **Copia `hooks.c`** dalla variante esistente più vicina e aggiorna:
   - La costante GPIO del pulsante di recupero in modo che corrisponda all'hardware della scheda.
   - `OTADATA_OFFSET` e `OTADATA_BACKUP_OFFSET` in modo che corrispondano al CSV delle partizioni della nuova scheda.
   - Aggiungi le funzioni helper `buzzer_tone()` / `beep_*()` se la scheda ha un buzzer.

3. **Aggiungi `CMakeLists.txt`** in `custom_bootloader/`:
   ```cmake
   idf_component_register(SRCS "hooks.c" INCLUDE_DIRS ".")
   ```

4. **Verifica il CSV delle partizioni** — l'indirizzo del settore di backup non deve sovrapporsi ad alcuna partizione definita dall'applicazione.

5. **Aggiorna l'app di fabbrica** (`main.c`) per usare gli stessi valori `OTADATA_BACKUP_OFFSET` e `BACKUP_MAGIC`, così `restore_otadata_from_backup()` può individuare il backup scritto dal bootloader.

6. **Distribuisci** usando gli script factory tools della scheda — vedi [factory_tools](factory_tools.md) per le helper `flash_all.py` e `flash_factory.py`.

---

## Proprietà di sicurezza

| Proprietà | Come viene garantita |
|---|---|
| Nessuna perdita di dati se il pulsante viene tenuto premuto troppo a lungo | Timeout di rilascio (5 s): se non viene rilasciato, `backup_and_erase_otadata()` non viene mai chiamata |
| Nessuna perdita di dati in caso di errore di flash | Ogni operazione di flash viene verificata in modo indipendente; la funzione esce anticipatamente prima che `otadata` venga cancellata |
| Avvio di fabbrica idempotente | Il settore di backup viene cancellato dall'app di fabbrica dopo un ripristino riuscito; rientrare nella modalità di fabbrica senza premere un pulsante non trova alcun magic valido e salta il ripristino |
| Nessuna dipendenza da FreeRTOS / heap | Vengono usate solo le funzioni ROM per la flash SPI e i ritardi ROM — valide nel contesto del bootloader |
| Allineamento delle partizioni | Le costanti in `hooks.c` devono rispecchiare il CSV; le discrepanze vengono individuate durante il bring-up della scheda |

---

## Documentazione correlata

- [factory_app.md](factory_app.md) — menu di recupero, `restore_otadata_from_backup()`, flusso di lavoro per il flash su SD
- [factory_tools.md](factory_tools.md) — script di distribuzione `flash_all.py` e `flash_factory.py`
- [build_system.md](tools_build_scripts.md) — pipeline delle varianti di build per scheda
- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — variante di bootloader per PiBot Pendant v1.0 con supporto per il buzzer


## Documenti di progettazione (repository)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
- [bootloader_technical_doc](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/bootloader_technical_doc.md)
