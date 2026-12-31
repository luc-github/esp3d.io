---
title: "ESP3DValues — Bus di stato osservabile"
---

# ESP3DValues — Bus di stato osservabile

`ESP3DValues` è il sistema reattivo centrale per la gestione dello stato nel firmware ESP3D-TFT.  
Implementa un **pattern publish-subscribe (pub/sub)** che disaccoppia i produttori di dati del firmware CNC (trasporti, gestori GCode) dai consumatori dell'interfaccia (schermate, componenti), senza polling, con piena sicurezza dei thread e un'impronta di memoria progettata per l'heap limitato dell'ESP32.

---

## Indice

1. [Scopo](#1-scopo)
2. [Panoramica dell'architettura](#2-panoramica-dellarchitettura)
3. [Strutture dati](#3-strutture-dati)
4. [Layout della memoria](#4-layout-della-memoria)
5. [Catalogo dei valori](#5-catalogo-dei-valori)
6. [Ciclo di vita](#6-ciclo-di-vita)
7. [Operazioni principali](#7-operazioni-principali)
8. [Flusso di aggiornamento](#8-flusso-di-aggiornamento)
9. [Modello di sottoscrizione](#9-modello-di-sottoscrizione)
10. [Modello di sicurezza dei thread](#10-modello-di-sicurezza-dei-thread)
11. [Mappa di integrazione dei componenti](#11-mappa-di-integrazione-dei-componenti)
12. [Costanti di configurazione](#12-costanti-di-configurazione)
13. [Documentazione correlata](#13-documentazione-correlata)

---

## 1. Scopo

`ESP3DValues` risolve un problema specifico: **come propagare rapidamente lo stato della macchina CNC (posizioni, velocità, stato) che cambia in continuazione, dai task di trasporto in background al task dell'interfaccia LVGL, senza polling, senza race condition e senza esaurire l'heap dell'ESP32.**

Impegni chiave di progettazione:

- **Guidato dagli eventi** — nessun task esegue il polling di un valore; tutti gli aggiornamenti passano attraverso `set_value()` → `handle()` → callback
- **Sicuro per LVGL** — tutte le callback degli iscritti vengono eseguite esclusivamente dal task LVGL (Core 1), quindi i widget possono essere aggiornati direttamente senza sincronizzazione aggiuntiva
- **Parco di memoria** — le definizioni risiedono nella Flash (RODATA), i buffer di runtime sono un unico blocco contiguo dell'heap e gli iscritti usano un pool piatto con puntatori a funzione anziché `std::function`
- **A prova di deadlock** — le callback vengono sempre invocate _dopo_ il rilascio del mutex interno, quindi le chiamate ri-entrant a `set_value()` o `unsubscribe()` dall'interno di una callback non possono causare deadlock

---

## 2. Panoramica dell'architettura

```mermaid
graph TB
    subgraph Producers["Produttori (attività in background)"]
        GH["GCode Handler\n(target/cnc/*)"]
        NET["Rete / Trasporto\n(Seriale, BT, Socket, WS)"]
        UPD["Servizio di aggiornamento"]
    end

    subgraph ValuesModule["Modulo ESP3DValues\n(main/modules/values/)"]
        SV["set_value()\nAggiornamento della coda"]
        Q["Coda di aggiornamento\n(circolare, 30 slot)"]
        RT["Pool di buffer runtime\n(DRAM - malloc singolo)"]
        DEF["Definizioni statiche\n(Flash / RODATA)"]
        SUB["Pool di sottoscrittori\n(48 slot, liste concatenate)"]
        H["handle()\nEstrazione dalla coda → Notifica"]
    end

    subgraph Consumers["Consumatori (LVGL task - Core 1)"]
        UI["Schermate e componenti dell'interfaccia web"]
        AM["Monitor attività"]
    end

    GH -->|set_value| SV
    NET -->|set_value| SV
    UPD -->|set_value| SV
    SV --> Q
    DEF -.->|definisce la dimensione e inizializza| RT
    Q -->|dequeue| H
    H -->|write| RT
    H -->|callback di snapshot| SUB
    H -->|invocazione delle callback| UI
    H -->|invocazione delle callback| AM
    RT -.->|get_value| UI
```

---

## 3. Strutture dati

### `ESP3DValuesDefinition` (Flash / RODATA)

Descrizione di ogni valore a tempo di compilazione. Memorizzata come array `const` in Flash — non viene mai copiata in DRAM.

| Campo | Tipo | Descrizione |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | Identificatore univoco di questo valore |
| `type` | `ESP3DValuesType` | Tipo di dati (`byte_t`, `integer_t`, `string_t`, `float_t`) |
| `size` | `size_t` | Lunghezza massima in byte della stringa di valore (escluso il terminatore null) |
| `initial_value` | `const char*` | Puntatore a una stringa letterale in Flash usata all'inizializzazione e in `clear()` |

### `ESP3DValueRuntime` (DRAM)

Stato runtime per singolo valore. Il puntatore `value` punta all'interno della singola allocazione `_buffer_pool` — nessuna `malloc` per singolo valore.

| Campo | Tipo | Descrizione |
|-------|------|-------------|
| `value` | `char*` | Puntatore nel buffer pool; sempre terminato con NUL |

### `ESP3DValuesUpdate` (DRAM — coda)

Uno slot nella coda di aggiornamento circolare. Esistono al massimo 30 voci contemporaneamente.

| Campo | Tipo | Descrizione |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | Quale valore viene aggiornato |
| `value[128]` | `char[]` | La nuova stringa di valore (max `MAX_VALUE_LENGTH`) |
| `action` | `ESP3DValuesCbAction` | `Add`, `Delete`, `Clear` o `Update` |

### `SubscriptionSlot` (DRAM — pool)

Una voce nel pool piatto dei sottoscrittori. Forma una lista semplicemente collegata intrusiva per valore.

| Campo | Tipo | Dimensione | Descrizione |
|-------|------|------|-------------|
| `callback` | `callbackFunctionPtr_t` | 4 B | Puntatore a funzione grezzo — evita l'overhead di `std::function` |
| `next_slot` | `int8_t` | 1 B | Slot successivo nella catena per questo valore (`-1` = fine) |
| `in_use` | `bool` | 1 B | Flag di allocazione del pool |
| _(padding)_ | — | 2 B | Allineamento a 8 B totali |

### Firma della callback

```c
typedef bool (*callbackFunctionPtr_t)(
    ESP3DValuesIndex    index,   // Which value changed
    const char*         value,   // New value string
    ESP3DValuesCbAction action   // What happened (Update / Add / Delete / Clear)
);
```

---

## 4. Layout della memoria

```mermaid
block-beta
    columns 2
    block:flash["Flash / RODATA"]:2
        defs["static_values_definitions[]\nESP3DValuesDefinition × N\n(indice, tipo, dimensione, puntatore init_val)"]
        inits["Letterali stringa\n'0.000', '?', 'idle', …"]
    end
    block:dram["DRAM - Heap"]:2
        rtarr["_runtime_values[]\nESP3DValueRuntime × N\n(solo puntatori char*)"]
        pool["_buffer_pool\nMalloc singola - tutte le stringhe dei valori\ncontigue, terminate con NUL"]
        subpool["_subscriber_pool[]\nSubscriptionSlot × 48"]
        firstsub["_first_subscriber[]\nint8_t × N\n(testa della lista concatenata per valore)"]
        queue["_update_queue[]\nESP3DValuesUpdate × 30"]
    end
```

**L'allocazione in un unico blocco** è la scelta di progettazione critica: invece di chiamare `malloc` una volta per ogni valore, `initialize()` calcola la dimensione totale del buffer necessaria (somma di tutti i `definition.size + 1`), la alloca in un'unica volta e poi distribuisce al suo interno i puntatori. In questo modo si minimizza la frammentazione dell'heap su un heap ESP32 già limitato.

---

## 5. Catalogo dei valori

I valori sono dichiarati in tre file tramite lo **schema X-macro**. La macro `ESP3D_VAL_DEF(name, type, size, init)` viene ridefinita prima di ogni include — come voce di enum in `esp3d_values_list.h` e come riga della tabella delle definizioni in `esp3d_values.cpp` — così gli stessi file `.inc` servono entrambi gli scopi senza duplicazioni.

### 5.1 Valori principali (`esp3d_values.cpp` — sempre presenti)

| Indice | Tipo | Dimensione | Init | Descrizione |
|-------|------|------|------|-------------|
| `connection_status` | string | 16 | `"?"` | Stato della connessione di trasporto (`U`/`T`/`C`/`?`/`A`) |
| `server_status` | string | 16 | `"?"` | Raggiungibilità del server CNC |
| `firmware_status` | string | 128 | `"?"` | Stringa grezza dello stato della macchina fornita dal firmware |
| `orientation` | string | 1 | `"0"` | Rotazione / orientamento dello schermo |
| `target_fw_info` | string | 32 | `"?"` | Riepilogo della versione del firmware di destinazione |
| `local_message_history` | string | 128 | `""` | Messaggi di sistema locali della pulsantiera (avvisi su risorse/temi) |
| `critical_alert` | string | 128 | `""` | Avviso critico sollevato fuori dall'interfaccia (task dell'host gcode): `"<kind>[:<details>]"` (ad esempio `overflow:free=… largest=…`) apre l'avviso critico sopra la schermata attiva; vuoto = cancellato. Vedi [firmware_status.md](firmware_status.md#critical-alert-criticalalert) (a14) |

#### Valori principali condizionali

| Indice | Condizione di build | Descrizione |
|-------|-----------------|-------------|
| `status_bar_label` | `ESP3D_HAS_STATUS_BAR` | Etichetta mostrata nella barra di stato |
| `current_ip` | `ESP3D_WIFI_FEATURE` | Indirizzo IP WiFi attuale |
| `socket_server_status` | `ESP3D_SOCKET_SERVER_FEATURE` | Stato del server Telnet: `S` client, `X` nessuno, `F` autenticazione non riuscita, `.` arrestato (dimensione 2, init `.`). Dichiarato nell'enum degli indici ma assente dalle definizioni prima di a14, quindi ogni `set_value()` falliva |
| `update_progress` | `ESP3D_UPDATE_FEATURE` | Avanzamento dell'aggiornamento OTA/SD `0`–`100` |
| `update_status` | `ESP3D_UPDATE_FEATURE` | Messaggio di stato dell'aggiornamento leggibile da un utente |

### 5.2 Valori di sistema CNC (`esp3d_system_values_defs.inc`)

Condivisi tra **tutti** i target di firmware CNC (grbl, grblHAL, FluidNC).

| Gruppo | Indici | Note |
|-------|---------|-------|
| Posizione macchina (MPos) | `position_mx/my/mz/ma/mb/mc` | Dal report di stato |
| Posizione di lavoro (WPos) | `position_wx/wy/wz/wa/wb/wc` | Dal report di stato |
| Offset coordinate di lavoro (WCO) | `wco_x/y/z/a/b/c` | Dal report di stato |
| Velocità | `feed_rate`, `spindle_speed`, `rapid_rate` | Velocità in tempo reale |
| Override | `feed_override`, `rapid_override`, `spindle_override` | Valori percentuali |
| Stato della macchina | `pin_states`, `accessory_states`, `homed_state`, `tool_length_ref` | Stati dei pin e degli accessori in tempo reale |
| Buffer del planner | `buffer_blocks`, `buffer_bytes` | Capienza di pianificazione disponibile |
| Stato del parser | `parser_state`, `current_unit` | Stato modale da `$G`; `current_unit`: `"0"`=mm, `"1"`=in |
| Lavoro | `job_status`, `job_progress`, `job_duration`, `job_filename`, `job_total_lines`, `job_current_line` | Avanzamento dello streaming GCode |
| Varie | `axis_count`, `axis_names`, `probe_status`, `last_error_status`, `message_history` | Configurazione degli assi, risultato della sonda, cronologia errori |
| Informazioni firmware | `fw_version`, `board_name`, `fw_has_sd`, `fw_has_mpg` | Popolate da `$I` / sequenza di benvenuto all'avvio |

### 5.3 Valori specifici del target (`esp3d_target_values_defs.inc`)

Ogni target di firmware fornisce il proprio file `.inc` in `main/target/cnc/<fw>/`.

#### grbl / grblHAL

| Indice | Descrizione |
|-------|-------------|
| `firmware_file_entry` | Voce di file attuale durante l'elenco dei file del firmware |
| `planner_blocks` | Profondità del buffer del planner (il formato differisce tra grbl e grblHAL) |
| `homing_cycle_x/y/z/a/b/c` | Flag di capacità del ciclo di homing per singolo asse |
| `homing_single_x/y/z/a/b/c` | Flag di supporto dell'homing a singolo asse per singolo asse |

#### FluidNC / none

`main/target/cnc/fluidnc/` e `main/target/none/` forniscono i propri valori specifici del target tramite lo stesso meccanismo `.inc`.

---

## 6. Ciclo di vita

```mermaid
stateDiagram-v2
    [*] --> Constructed : ESP3DValues() - inizializzazione del mutex
    Constructed --> Initialized : initialize()
    note right of Initialized
        Alloca:
          _runtime_values[]
          _buffer_pool (una sola malloc)
          _subscriber_pool[]
          _first_subscriber[]
        Imposta tutti i valori a initial_value
    end note
    Initialized --> Running : handle() chiamata a ogni tick LVGL
    Running --> Running : set_value() / subscribe() / unsubscribe()
    Running --> Cleared : clear() - reimposta tutti i valori a initial_value
    Cleared --> Running : riprende normalmente
    Running --> Destroyed : ~ESP3DValues()
    note right of Destroyed
        unsubscribe_all()
        free(_buffer_pool)
        free(_runtime_values)
        free(_subscriber_pool)
        free(_first_subscriber)
        pthread_mutex_destroy()
    end note
    Destroyed --> [*]
```

---

## 7. Operazioni principali

### `initialize()`

Deve essere chiamato una volta prima di qualsiasi altro metodo. Assegna i quattro blocchi dell'heap (array dei valori runtime, pool di buffer, pool di subscriber, array degli indici del primo subscriber), inizializza tutti i valori dalle definizioni in Flash e azzera la coda di aggiornamento.

### `handle()`

Chiamato dal task LVGL a ogni tick (tramite `UIManager` / `tft_ui_task`). Svuota la coda circolare di aggiornamento una voce alla volta. Per ogni voce:

1. Acquisisce il mutex
2. Estrae un `ESP3DValuesUpdate` dalla coda
3. Scrive il nuovo valore nel pool di buffer (solo se differisce dal valore attuale — **rilevamento delle modifiche**; un valore invariato NON viene notificato, tranne i valori di stream, vedi sotto)
4. Crea una copia della lista collegata dei subscriber in un array locale sullo stack
5. Rilascia il mutex
6. Invoca tutte le callback copiate fuori dal mutex

### `set_value(index, value, action)`

Thread-safe; può essere chiamato da qualsiasi task FreeRTOS. Acquisisce il mutex, verifica se lo stesso indice ha già una voce in attesa nella coda (in tal caso la **sostituisce** sul posto invece di aggiungerla), poi accoda. Restituisce `false` se la coda è piena (30 voci).

**Conseguenze per i sottoscrittori (insidie):**
- Notifica solo in caso di cambiamento: una macchina a stati che invia un comando e poi attende un valore che potrebbe *già* avere (ad es. `firmware_status == "IDLE"` dopo `?`) non riceve mai la callback. Leggi prima il valore corrente con `get_value(index, buf, size)` (vedi schermata di probe `startProbeSequence()`).
- Coalescenza: un valore intermedio breve (ad es. `RUN` tra due `IDLE`) può essere sovrascritto nella coda prima che `handle()` venga eseguita e non viene mai visto.

### Valori in streaming (`is_stream_value()`)

I valori che portano un aggiornamento **per riga del firmware** (attualmente `firmware_file_entry`, voci dell'elenco SD) bypassano entrambi i meccanismi: non vengono mai uniti a una voce della coda in attesa e vengono notificati anche quando sono identici al valore precedente — altrimenti una raffica di righe dell'elenco conserverebbe solo l'ultima e le righe ripetute andrebbero perse.

### Valori di attivazione (`is_trigger_value()`)

I valori usati solo come **trigger di notifica** (attualmente `message_history` e `local_message_history`: il valore è il testo dell'ultimo messaggio, i sottoscrittori rileggono l'intera cronologia dal rispettivo provider) bypassano solo il rilevamento delle modifiche: vengono notificati anche quando sono identici al valore precedente (lo stesso messaggio del firmware ricevuto due volte è comunque una nuova voce della cronologia, altrimenti l'elenco della schermata di stato del firmware non si aggiornerebbe), ma vengono comunque uniti nella coda (un solo aggiornamento copre un numero qualsiasi di nuove voci).

### `set_value_wait(index, value, max_wait_ms = 500, action)`

Come `set_value()`, ma quando la coda è piena attende a passi di 10 ms (1 tick con `FREERTOS_HZ=100`) fino a `max_wait_ms` che `handle()` la svuoti, invece di scartare l'aggiornamento (una raffica di elenco a 115200 baud, ~3 ms per riga, può superare il ciclo dell'interfaccia, che svuota la coda al massimo ogni ~100 ms). Usato dai gestori gcode di FluidNC / grblHAL per `firmware_file_entry`. **Non deve essere chiamato dal task che esegue `handle()`** (task dell'interfaccia): attenderebbe sé stesso fino al timeout.

### `get_value(index)` _(precedente — puntatore non sicuro)_

Restituisce un puntatore diretto al buffer interno attivo. Veloce, ma il contenuto puntato può cambiare in modo concorrente. Sicuro solo quando viene chiamato dal task LVGL (lo stesso task che esegue `handle()`).

### `get_value(index, out_buffer, out_size)` _(copia sicura)_

Acquisisce il mutex, copia il valore corrente nel buffer del chiamante, poi lo rilascia. Preferibile da qualsiasi task diverso dal task LVGL.

### `subscribe(index, callback)` / `unsubscribe(index, callback)`

Entrambi thread-safe. `subscribe` deduplica (restituisce silenziosamente `true` se la callback è già registrata). `unsubscribe` scorre la lista concatenata relativa all'indice indicato e libera lo slot del pool. `unsubscribe_all()` azzera l'intero pool in modo atomico.

---

## 8. Flusso di aggiornamento

```mermaid
sequenceDiagram
    participant T as Task di trasporto<br/>(Core 0)
    participant V as ESP3DValues
    participant Q as Coda di aggiornamento
    participant L as Task LVGL<br/>(Core 1)
    participant CB as Callback schermo

    T->>V: set_value(index, "1.234", Update)
    V->>V: blocca mutex
    V->>Q: cerca un indice duplicato
    alt duplicato trovato
        V->>Q: sostituisci il valore nella voce esistente
    else nessun duplicato e coda non piena
        V->>Q: accoda un nuovo ESP3DValuesUpdate
    end
    V->>V: sblocca mutex

    loop a ogni tick di LVGL
        L->>V: handle()
        V->>V: blocca mutex
        V->>Q: estrai l'aggiornamento successivo dalla coda
        V->>V: confronta il nuovo valore con quello attuale
        alt il valore è realmente cambiato
            V->>V: strncpy nel pool di buffer
            V->>V: copia la catena dei sottoscrittori in un array locale
        end
        V->>V: sblocca mutex
        alt il valore è realmente cambiato
            loop per ogni callback copiata
                V->>CB: callback(index, new_value, action)
                CB->>CB: aggiorna il widget LVGL<br/>(sicuro - sempre sul task LVGL)
            end
        end
    end
```

---

## 9. Modello di sottoscrizione

Ogni indice di valore ha la propria **lista concatenata monodirezionale intrusiva** di voci `SubscriptionSlot`, tutte estratte da un pool flat condiviso di 48 slot in totale.

```mermaid
graph LR
    FS["_first_subscriber[pos_A]\n= slot 3"]
    FS --> S3["Slot 3\ncb: onPositionUpdate\nnext: 7"]
    S3 --> S7["Slot 7\ncb: onJogUpdate\nnext: -1 (fine)"]

    FS2["_first_subscriber[pos_B]\n= slot 1"]
    FS2 --> S1["Slot 1\ncb: onStatusUpdate\nnext: -1 (fine)"]

    FREE["Slot liberi\nin_use=false\nslot 0, 2, 4, 5…"]
```

**Sottoscrizione:**

1. Cerca `pos = get_index_position(index)`
2. Scorri la catena in `_first_subscriber[pos]` per rilevare i duplicati
3. `allocate_slot()` — trova nel pool il primo slot con `in_use == false`
4. Imposta `callback` e inserisce in testa alla lista concatenata

**Disiscrizione:**

1. Scorri la catena relativa all'indice indicato
2. Ricongiungi `prev.next_slot` attorno allo slot trovato
3. `free_slot()` — contrassegna lo slot come non utilizzato e azzera la callback

**Pattern snapshot-before-invoke** (in `handle()`):
La catena dei sottoscrittori viene copiata in un array locale sullo stack mentre il mutex è detenuto. Le callback vengono poi invocate dopo il rilascio del mutex. Questo evita due classi di bug:

- **Deadlock**: una callback che richiama `set_value()` dentro `ESP3DValues` riacquisirebbe lo stesso mutex non ricorsivo
- **ABA / invalidazione della scansione**: una callback che chiama `unsubscribe()` mentre la catena viene scandita

---

## 10. Modello di sicurezza dei thread

```mermaid
graph LR
    T0["Compiti del Core 0\nTransport / GCode Handler"] -->|"set_value()\nacquisisce il mutex"| MTX["pthread_mutex_t\n_mutex"]
    T1["Compito LVGL del Core 1\nhandle() / get_value sicuro"] -->|"handle() / get_value(sicuro)\nacquisisce il mutex"| MTX
    MTX --> SHARED["Pool dei buffer\nCoda di aggiornamento\nPool dei subscriber"]
```

| Aspetto | Meccanismo |
|---------|-----------|
| Race condition in scrittura/lettura della coda | `pthread_mutex_t` protegge tutte le operazioni di lettura/scrittura della coda |
| Race condition in scrittura/lettura del buffer | Mutex mantenuto durante `strncpy` in `handle()` e `get_value()` sicuro |
| Reentrantezza delle callback / deadlock | Lista dei sottoscrittori salvata in uno snapshot **sotto** il mutex; callback eseguite **fuori** da esso |
| Problema ABA della lista dei sottoscrittori durante la notifica | Snapshot preso prima dell'esecuzione delle callback; nessuna scansione live durante l'invocazione |
| Sicurezza dei thread LVGL | `handle()` viene chiamato solo dal task LVGL; quindi tutte le callback vengono eseguite sul Core 1 |

> ⚠️ **Regola critica**: chiama `handle()` esclusivamente dal task LVGL. Gli aggiornamenti dei widget dell'interfaccia eseguiti dalle callback dei sottoscrittori sono sicuri proprio perché questa invariante viene mantenuta. Violandola causerà una corruzione di LVGL.

---

## 11. Mappa di integrazione dei componenti

### Produttori — scrivono i valori tramite `set_value()`

| Componente | Modulo di origine | Valori scritti |
|-----------|---------------|----------------|
| `ESP3DGCodeHandlerService` | [Integrazione del firmware CNC](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Tutti i valori di sistema + di destinazione CNC (posizioni, stato, override, avanzamento del lavoro…) |
| `ESP3DSerialClient`, `ESP3DBTSerialClient`, `ESP3DBTBleClient`, `ESP3DSocketClient`, `ESP3DUsbSerialClient` | [Trasporti di comunicazione](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `connection_status`, `server_status` |
| `ESP3DNetwork` | [Rete e servizi web](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `current_ip`, `connection_status` |
| `ESP3DUpdateService` | Archiviazione e configurazione | `update_progress`, `update_status` |
| `UIManager` | [Framework dell'interfaccia](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `orientation`, `firmware_status`, `local_message_history` |

### Consumatori — si registrano tramite `subscribe()` e reagiscono nelle callback

| Schermata / Componente | Valori sottoscritti | Scopo |
|--------------------|------------------|---------|
| `status_screen` | posizioni, override, stato del lavoro, feed/fuso, buffer del planner, pin, connessione | Display principale dello stato CNC |
| `jog_screen` | posizioni, connessione, pin, buffer del planner, numero di assi | Display del jogging e interblocco di sicurezza |
| `probe_screen` | posizioni, connessione, stato del firmware, pin, stato della sonda, numero di assi | Flusso di lavoro della sonda |
| `firmware_status_screen` | `firmware_status`, `message_history` | Registro dei messaggi grezzi del firmware |
| `connection_status_screen` | `connection_status`, `socket_server_status` | Overlay indicatore di trasporto/server |
| `files_screen` | `firmware_status`, `firmware_file_entry` | Elenco dei file dal firmware |
| `update_screen` | `update_progress`, `update_status` | Barra di avanzamento dell'aggiornamento OTA/SD |
| `main_screen` | `connection_status` | Indicatore di blocco della navigazione |
| `information_screen` | `fw_version`, `board_name`, `axis_count`, `axis_names`, tutte le informazioni di sistema | Display delle informazioni del firmware e della macchina |
| `change_tool_screen` | `connection_status`, `firmware_status`, `parser_state` | Stato del flusso di lavoro per il cambio utensile |
| `activity_monitoring` | `server_status` | Monitoraggio del timeout di attività |

### Chiamato da `handle()`

`handle()` viene invocato da `tft_ui_task` → `UIManager::handle()` a ogni tick del timer LVGL.  
Vedi [`esp3d_core.md`](esp3d_core.md) per il ciclo completo del task dell'interfaccia e l'inizializzazione del sistema.

```mermaid
graph LR
    TICK["Tick di FreeRTOS LVGL"] --> UI["UIManager::handle()"]
    UI --> VAL["esp3dXValues.handle()"]
    VAL --> CB["Callback della schermata\nAggiornamenti dei widget LVGL"]
```

---

## 12. Costanti di configurazione

Definite in `main/modules/values/esp3d_values.h`:

| Costante | Valore | Scopo |
|----------|-------|---------|
| `MAX_TOTAL_SUBSCRIBERS` | `48` | Posti totali di sottoscrizione condivisi tra **tutti** i valori. Aumentato da 38 in a14: budget = sottoscrittori permanenti (componenti di stato della connessione / del firmware, avviso critico, monitoraggio dell'attività: circa 6) + la schermata più grande attiva nello stesso momento (schermata jog CNC: 33 con il badge / pulsante WCS). Con 38 le sottoscrizioni della schermata jog fallivano e i pulsanti di homing mancavano. Costo per posto: 8 byte di heap + 4 byte dello stack del task LVGL (snapshot di `handle()`) |
| `MAX_VALUE_LENGTH` | `128` | Lunghezza massima della stringa memorizzata nella coda di aggiornamento |
| `MAX_UPDATE_QUEUE_SIZE` | `30` | Capacità della coda circolare per gli aggiornamenti in sospeso |
| `INVALID_SLOT_INDEX` | `-1` | Sentinella: fine della lista concatenata / nessun sottoscrittore |

> **Linee guida per il dimensionamento:**
>
> - Se `subscribe()` restituisce `false`, aumenta `MAX_TOTAL_SUBSCRIBERS`.
> - Se i log mostrano "Update queue full", aumenta `MAX_UPDATE_QUEUE_SIZE`.
> - Entrambe le costanti rientrano nell'intervallo di `uint8_t` / `int8_t`; mantienile piccole per restare nei vincoli di heap dell'ESP32 e sulla dimensione delle struct.
> - `MAX_VALUE_LENGTH` (buffer della coda) è indipendente dal `size` del singolo valore nella tabella delle definizioni; i valori più lunghi di 128 byte verranno troncati nella coda anche se la loro definizione ne consente di più.

---

## 13. Documentazione correlata

| Documento | Rilevanza |
|----------|-----------|
| [`esp3d_core.md`](esp3d_core.md) | Piattaforma principale, `ESP3DX::begin()`, inizializzazione del sistema e task LVGL |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Come i trasporti impostano `connection_status` e `server_status` |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Come gli handler GCode analizzano le risposte del firmware e scrivono i valori CNC |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Macchina a stati che gestisce gli aggiornamenti dei valori durante lo streaming del job |
| [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Come le schermate si sottoscrivono ai valori e rispondono alle callback |
| [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Ciclo di vita di sottoscrizione/annullamento della sottoscrizione legato alla creazione/distruzione delle schermate |
| [`esp3d_log.md`](esp3d_log.md) | Macro di logging (`esp3d_log`, `esp3d_log_e`) usate in tutto il modulo dei valori |
