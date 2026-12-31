---
title: "esp3d_core"
---

# esp3d_core

Il modulo `esp3d_core` è il livello fondativo del firmware ESP3D-X. Gestisce il ciclo di vita del bootstrap del firmware, tutte le impostazioni persistenti, il bus dei messaggi tra i moduli, il dispatcher dei comandi `[ESP...]`, il livello di astrazione hardware, le utilità per il display LVGL (incluso lo snapshot dello schermo), una cronologia di messaggi diagnostici a livello di sistema e una serie di helper per le stringhe che garantiscono la sicurezza della memoria. Ogni altro modulo dipende dai servizi definiti qui.

---

## Indice

1. [Panoramica dell'architettura](#panoramica-dellarchitettura)
2. [Componenti](#componenti)
   - [ESP3DX — Bootstrap](#esp3dx--bootstrap)
   - [ESP3DSettings — impostazioni persistenti NVS](#esp3dsettings--impostazioni-persistenti-nvs)
   - [ESP3DJsonSettings — parser di configurazione INI / JSON](#esp3djsonsettings--parser-di-configurazione-ini--json)
   - [ESP3DClient & ESP3DMessage — bus dei messaggi](#esp3dclient-ed-esp3dmessage--bus-dei-messaggi)
   - [ESP3DCommands — dispatcher di comandi](#esp3dcommands--dispatcher-di-comandi)
   - [esp3d_hal / Esp3dTimout — astrazione hardware](#esp3d_hal--esp3dtimout--astrazione-hardware)
   - [Utilità LVGL — snapshot & controllo del timer](#utilità-lvgl--snapshot-e-controllo-dei-timer)
   - [Cronologia dei messaggi di sistema](#cronologia-dei-messaggi-di-sistema)
   - [esp3d_string — utilità per le stringhe](#esp3d_string--utilità-per-le-stringhe)
3. [Grafo di dipendenza dei componenti](#grafico-delle-dipendenze-tra-i-componenti)
4. [Sequenza di inizializzazione](#sequenza-di-inizializzazione)
5. [Flusso di dati del bus dei messaggi](#flusso-di-dati-del-message-bus)
6. [Flusso del sistema di impostazioni](#flusso-del-sistema-di-impostazioni)
7. [Flusso di cattura dello snapshot](#flusso-di-cattura-dello-snapshot)
8. [Vincoli di memoria & thread-safety](#vincoli-di-memoria-e-thread-safety)
9. [Riferimento dei tipi principali](#riferimento-dei-tipi-principali)
10. [Documentazione correlata](#documentazione-correlata)

---

## Panoramica dell'architettura

```mermaid
graph TB
    subgraph esp3d_core["esp3d_core - Piattaforma e infrastruttura principali"]
        direction TB
        ESP3DX["ESP3DX\nCiclo di vita del bootstrap"]
        Settings["ESP3DSettings\nImpostazioni basate su NVS"]
        JsonSettings["ESP3DJsonSettings\nParser di config INI / JSON"]
        Client["ESP3DClient\nCode di messaggi (RX/TX)"]
        Message["ESP3DMessage\nStruct portatrice di messaggi"]
        Commands["ESP3DCommands\nDispatcher di comandi [ESP...]"]
        HAL["esp3d_hal\nHAL · timing · Esp3dTimout"]
        LvglUtils["esp3d_lvgl\nSnapshot · pausa/ripresa timer"]
        SysMsg["Cronologia messaggi di sistema\nRing buffer + hook di log"]
        StringUtils["esp3d_string\nHelper per stringhe (thread-local)"]
    end

    entry_point["entry_point\nmain/main.cpp"] -->|"ESP3DX::begin()"| ESP3DX
    ESP3DX --> Settings
    ESP3DX --> Client
    ESP3DX --> Commands

    Commands --> Settings
    Commands --> Client
    Client --> Message

    LvglUtils -->|"istantanea → sd"| Storage["Archiviazione e configurazione\n(esp3d_sd)"]
    SysMsg -->|"set_value()"| Values["valori\nESP3DValues"]
    SysMsg -->|"hook di log"| Log["esp3d_log"]

    Commands -->|"ESP900/ESP901/..."| CNCModules["Moduli CNC / Trasporto"]
    Settings -->|"lettura/scrittura NVS"| NVS[("NVS Flash")]
    JsonSettings -->|"file INI"| FlashFS[("Flashare FS / SD")]
```

---

## Componenti

### ESP3DX — Bootstrap

**File:** `main/core/includes/esp3d_x.h`

`ESP3DX` è il proprietario unico di primo livello del ciclo di vita dell'intero firmware. Viene istanziato una sola volta (`main/main.cpp → app_main`) ed espone solo due metodi:

| Metodo | Descrizione |
|--------|-------------|
| `begin()` | Inizializza tutti i sottosistemi in ordine di dipendenza (vedi sotto) |
| `end()` | Stub, restituisce `true` (non viene nulla arrestata) |

La classe è marcata `final`: non è pensata per essere estesa tramite sottoclassi. Funziona da composition root: nulla riguardo all'ordine interno di avvio trapela verso gli altri moduli.

```mermaid
sequenceDiagram
    participant main as app_main
    participant X as ESP3DX
    participant S as ESP3DSettings
    participant V as ESP3DValues
    participant UI as UI (esp3dXui / esp3dSmallUi)
    participant ST as esp3dXstream
    participant N as esp3dXnetwork

    main->>X: begin()
    X->>X: registra il motivo del reset, nvs_flash_init(), board_init()
    X->>S: convalida lo schema NVS (ripristino ai valori predefiniti se non valido)
    X->>X: servizi opzionali: audio, Lua, sensore, seriale USB, telecamera
    X->>X: flash del FS + SD, rilevamento dell'aggiornamento in sospeso (nessuna esecuzione)
    X->>V: initialize()
    X->>UI: traduzioni + task UI (o dashboard Small UI)
    X->>X: esecuzione dell'aggiornamento in modalità headless o tramite interfaccia, poi riavvio
    X->>ST: begin() - client di output CNC e host gcode
    X->>X: client di dispositivo USB CDC (comandi PC, se abilitato)
    X->>N: begin() - WiFi / BT
    X-->>main: successo
```

Note sull'ordine attuale:

- Il **motivo del reset** viene registrato a livello di errore appositamente (visibile a qualsiasi livello di log).
- Con un display, un motivo di reset **imprevisto** viene inoltre aggiunto alla cronologia dei messaggi di sistema dello schermo come errore, `Unexpected reboot: <reason>` (`UIManager::initialize()`), così da poterlo leggere nelle build di produzione in cui `esp3d_log` è escluso in compilazione. Gli avvi normali non vengono segnalati: accensione, pin di reset, `esp_restart()`, risveglio da deep sleep, reset USB / JTAG (flash del firmware o strumenti di debug). Caso tipico: `BROWNOUT` = calo della tensione di alimentazione (hub USB o cavo inadeguato, batteria scarica), non un bug del firmware.
- Un aggiornamento in sospeso (firmware, configurazione, risorse, patch delle risorse) viene solo **rilevato** prima dell'avvio dell'interfaccia; con un display, la schermata di aggiornamento lo esegue dopo che il primo frame è stato renderizzato (`waitFirstFrameRendered()`); senza display, esegue solo il log. Il livello Small UI non ha una schermata di aggiornamento: mostra l'avanzamento tramite i valori `update_progress` / `update_status`.
- **Dispositivo USB CDC** (`ESP3D_USB_CDC_DEVICE_FEATURE`): quando non è l'output CNC, il client di comandi del PC sulla CDC #0 si avvia dopo lo stream; un fallimento non fa fallire il boot. `[ESP935]DISABLE` mantiene il client fermo, ma il driver resta installato (la porta di log sulla CDC #1 continua a funzionare). Quando è l'output CNC (`[ESP950]USB-CDC`), è già lo stream ad averlo avviato.
- `esp3d_heap_milestone()` registra l'heap dopo ogni fase (`after_nvs_board`, `after_fs`, `after_lvgl_ui`, `after_gcode_stream`, `before_network_task`, `boot_complete`).

> Vedi [entry_point.md](entry_point.md) per il contesto di `app_main`.

---

### ESP3DSettings — Impostazioni persistenti NVS

**File:** `main/core/includes/esp3d_settings.h`

`ESP3DSettings` memorizza tutta la configurazione del firmware nella Non-Volatile Storage (NVS) di ESP-IDF. È la **sola fonte di verità** per tutto lo stato persistente: nessun altro modulo scrive direttamente su NVS.

#### Principi di progettazione

- **Accesso type-safe** — metodi di lettura/scrittura separati per tipo (`byte`, `uint32`, `string`, `IP`).
- **Scritture thread-safe** — un `pthread_mutex_t` serializza le sequenze di write+commit NVS e `reset()`. Le letture non usano lock perché NVS stessa è internamente thread-safe e restituisce sempre il vecchio o il nuovo valore committato, mai una lettura parziale.
- **Versionamento dello schema** — `checkSchemaVersion()` rileva layout NVS obsoleti dopo un aggiornamento del firmware e innesca un reset ai valori predefiniti. `reset()` stessa scrive la versione dello schema una volta memorizzati i valori predefiniti: senza di essa, il boot successivo vedeva la versione 0 (disallineamento maggiore) e faceva di nuovo reset, perdendo ogni impostazione modificata dopo il primo reset (ad esempio il client di output scelto al primo boot dopo una cancellazione del flash).
- **Validazione** — ogni scrittura pubblica è preceduta da un metodo di validazione prima di toccare NVS. Esempi di regole sensibili alla build:
  - `esp3d_radio_mode` accetta solo le modalità radio compilate nella build (off, WiFi STA / AP / setup AP, seriale BT, BLE); `esp3d_fallback_mode` (build WiFi) accetta solo off, STA, setup AP, AP limitata e seriale BT;
  - gli elenchi di jog step / feedrate (`esp3d_<axis>_jog_steps` / `_jog_feedrates`) accettano, oltre ai numeri, i tag di sezione `mm` / `in` (case-insensitive), vedi [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md);
  - `esp3d_jog_wheel_sensitivity` (build con encoder, target CNC) accetta 0–100 (0 = jog a passi classico).
- **Impostazioni IP** — `readUint32()` legge anche le impostazioni `ip_t` nelle build WiFi (e restituisce l'IP predefinito in caso di errore); l'API delle impostazioni restituiva un valore errato per queste.

#### Indice delle impostazioni

Le impostazioni sono enumerate in `ESP3DSettingIndex` (generato da file X-macro `.inc`). Questo mantiene l'header breve e consente alle impostazioni specifiche della scheda di estendere l'enum senza modificare il codice condiviso.

```mermaid
classDiagram
    class ESP3DSettingDescription {
        +ESP3DSettingIndex index
        +const char* nvs_key
        +ESP3DSettingType type
        +uint16_t size
        +const char* default_val
        +const char* ini_section
        +const char* ini_key
    }

    class ESP3DSettings {
        +bool begin()
        +uint8_t readByte(index)
        +uint32_t readUint32(index)
        +const char* readString(index, buf, len)
        +bool writeByte(index, value)
        +bool writeUint32(index, value)
        +bool writeString(index, value)
        +bool isValidStringSetting(value, index)
        +bool reset()
        -pthread_mutex_t _mutex
        -bool writeByte_nolock(index, value)
        -bool writeUint32_nolock(index, value)
    }

    ESP3DSettings --> ESP3DSettingDescription : usa la tabella
    ESP3DSettings --> NVS : lettura/scrittura
```

#### Tipi di impostazioni

| `ESP3DSettingType` | Archiviazione | Note |
|--------------------|---------|-------|
| `byte_t`           | 1 byte  | Enum, flag |
| `integer_t`        | 4 byte | Numeri di porta, baud rate |
| `string_t`         | variabile| SSID, nomi host, password |
| `ip_t`             | 4 byte | IP memorizzato come `uint32_t` |
| `float_t`          | ≤15 caratteri | Memorizzato come stringa ASCII |
| `mask` / `bitsfield` | variabile | Flag delle funzionalità |

#### Istanza globale

```cpp
extern ESP3DSettings esp3dXsettings;
```

---

### ESP3DJsonSettings — parser di configurazione INI / JSON

**File:** `main/core/includes/esp3d_json_settings.h`

`ESP3DJsonSettings` legge e scrive valori sezione/chiave da file di configurazione in stile INI (memorizzati nella flash o sulla SD). Viene utilizzato dal **servizio di aggiornamento** per applicare le impostazioni da un file di configurazione fornito dall'utente senza un flash completo.

| Metodo | Descrizione |
|--------|-------------|
| `readString(section, key)` | Restituisce il valore stringa per `[section] key =` |
| `writeString(section, key, value)` | Memorizza un valore nel file |

Un `pthread_mutex_t` protegge lo stato interno di parsing (`_value`, `_valueIndex`) per l'intera durata sia di `readString` sia di `writeString`: il mutex deve essere mantenuto durante l'iterazione del file perché, altrimenti, due task potrebbero corrompere lo stato condiviso del parser.

`ESP3DParseError` comunica ai chiamanti i motivi di errore strutturati invece di un semplice booleano.

```cpp
extern ESP3DJsonSettings esp3dXJsonSettings;
```

> Correlato: [Modulo Storage e configurazione](Storage_and_Configuration.md) (il servizio di aggiornamento lo utilizza per applicare patch INI da SD).

---

### ESP3DClient ed ESP3DMessage — Bus dei messaggi

**File:** `main/core/includes/esp3d_client.h`

Questi due tipi sono la spina dorsale di tutta la comunicazione tra moduli nel firmware. Ogni trasporto (Serial, BT, USB, Socket, WebSocket) e ogni servizio che produce o consuma dati eredita da `ESP3DClient`.

#### ESP3DMessage

Un singolo pacchetto che trasporta dati, passato tra i componenti:

```cpp
struct ESP3DMessage {
    uint8_t*                 data;
    size_t                   size;
    ESP3DClientType          origin;       // Sender identity
    ESP3DClientType          target;       // Intended receiver
    ESP3DAuthenticationLevel authentication_level;
    ESP3DRequest             request_id;   // HTTP request handle or numeric ID
    ESP3DMessageType         type;         // head | core | tail | unique
    ESP3DMessagePriority     priority;     // normal → back of queue; high → front
};
```

- `origin` / `target` usano `ESP3DClientType` (una enum con tutti i tipi di trasporto/servizio).
- `type` supporta lo streaming multi-parte: `head` apre una risposta, `core` trasporta i chunk di payload, `tail` la chiude, `unique` è un messaggio autonomo.
- **Priorità**: i messaggi `high` vengono inseriti in **testa** alla coda TX tramite `addFrontTxData()`, il che permette loro di essere inviati immediatamente, prima dei messaggi normali in coda.

#### ESP3DClient

Un gestore di code bidirezionale. Ogni trasporto concreto ne definisce una sottoclasse:

```mermaid
classDiagram
    class ESP3DClient {
        +bool addRxData(msg)
        +bool addTxData(msg)
        +bool addFrontTxData(msg)
        +bool enqueueTxByPriority(msg)
        +ESP3DMessage* popRx()
        +ESP3DMessage* popTx()
        +bool clearRxQueue()
        +bool clearTxQueue()
        +size_t getRxMsgsCount()
        +size_t getTxMsgsCount()
        +static ESP3DMessage* newMsg(...)
        +static void deleteMsg(msg)
        +static ESP3DMessage* copyMsg(msg)
        -deque~ESP3DMessage*~ _rx_queue
        -deque~ESP3DMessage*~ _tx_queue
        -pthread_mutex_t* _rx_mutex
        -pthread_mutex_t* _tx_mutex
        -size_t _rx_max_size
        -size_t _tx_max_size
    }

    class ESP3DSerialClient { }
    class ESP3DBTSerialClient { }
    class ESP3DSocketClient { }
    class ESP3DWebsocketClient { }

    ESP3DClient <|-- ESP3DSerialClient
    ESP3DClient <|-- ESP3DBTSerialClient
    ESP3DClient <|-- ESP3DSocketClient
    ESP3DClient <|-- ESP3DWebsocketClient
```

> Vedi [Communication_Transports.md](Communication_Transports.md) per le implementazioni dei trasporti.

#### Disciplina della coda

```mermaid
flowchart LR
    Producer -->|"priorità normale"| BackOfQueue["Coda TX\n(indietro)"]
    Producer -->|"priorità elevata"| FrontOfQueue["Coda TX\n(avanti)"]
    FrontOfQueue --> Dispatcher
    BackOfQueue --> Dispatcher
    Dispatcher -->|"popTx()"| Transport
```

- Le dimensioni massime della coda sono impostate per client tramite `setRxMaxSize()` / `setTxMaxSize()` (1024 byte come predefinito).
- `purgeRxByOrigin()` / `purgeTxByOrigin()` consentono l'eliminazione selettiva quando un trasporto si disconnette.
- `addRxData()` / `addTxData()` intercettano `std::bad_alloc` dal deque e registrano il totale libero + il blocco più grande.

#### Controllo di ammissione a bassa memoria

Ogni trasporto chiama `ESP3DClient::rxAdmit(origin, data, size)` nella sua `pushMsgToRxQueue()`, **prima di qualsiasi allocazione**. Soglie (`main/core/esp3d_client.cpp`): riserva di 6144 B liberi / blocco più grande di 2048 B; limite minimo assoluto per il collegamento CNC 3072 / 1024 B.

| Origine | Heap sopra la riserva | Sotto la riserva | Sotto il limite minimo assoluto del CNC |
|---|---|---|---|
| Collegamento CNC (client di output) | ammesso | vengono ammesse solo le righe vitali (`ok`, `error`, `ALARM:`, banner `Grbl…`, report di stato `<…>`); gli echo, `[MSG:…]`, `[GC:…]` vengono saltati | anche le righe vitali vengono rifiutate: saturazione della memoria (overflow) |
| Qualsiasi altro input | ammesso | rifiutato; all'interno di un burst (un'altra riga < 500 ms prima) o al 3° rifiuto entro 1 s → overflow, altrimenti viene scartata solo questa riga (scarto isolato) | — |

Un overflow (`esp3d_rx_overflow_raise()`) **chiude l'input**: ogni input viene rifiutato tranne il collegamento CNC, fino a Restart / Recover (`esp3d_rx_input_reopen()`), fatti salvi i singoli comandi realtime di sicurezza (`! ~ ? 0x18 0x85`, `esp3d_rx_is_safety_realtime()`). Nello stesso file sono presenti le altre bandiere di riga persa senza allocazione lette dal task host gcode: `esp3d_rx_line_lost()` / `esp3d_rx_buffer_lost()` (riga persa dopo l'ammissione, per origine), `esp3d_tx_line_lost()` (riga destinata al controller non inviata). Reazioni dell'host: [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) "Lost Lines, Input Overflow and Resets"; progettazione: [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §3.

---

### ESP3DCommands — Dispatcher di comandi

**File:** `main/core/includes/esp3d_commands.h`

`ESP3DCommands` analizza e instrada i comandi `[ESPNNN]` ricevuti da qualsiasi trasporto. È il punto di ingresso unificato per tutta la configurazione e il controllo del firmware tramite l'insieme di comandi ESP3D.

#### Flusso di smistamento

```mermaid
flowchart TD
    RX["Messaggio ESP3DMessage\nin ingresso da qualsiasi transport"] --> Check{"is_esp_command()"}
    Check -->|"No"| GCode["Inoltro a GCode Host"]
    Check -->|"Sì"| Auth{"Controllo del\nlivello di autenticazione"}
    Auth -->|"Fallito"| AuthErr["dispatchAuthenticationError()"]
    Auth -->|"Superato"| Exec["execute_internal_command(cmd, pos, msg)"]
    Exec --> Handler["ESP0 … ESP950\nhandler specifico"]
    Handler --> Dispatch["dispatch() → coda TX del client di destinazione"]
```

- `is_esp_command()` cerca il prefisso `[ESP` nel buffer dei messaggi.
- `get_param()` / `hasTag()` estraggono i parametri denominati dalla stringa del comando.
- `dispatch()` è sovraccaricato per accettare buffer grezzi, stringhe C o un `ESP3DMessage*` completo.
- `dispatchAnswer()` formatta i messaggi di risposta in JSON o in testo semplice.
- `_lastESP3DCmdOrigin` assorbe il `\n`/`\r` finale **solo sullo stesso trasporto** che ha inviato il comando — evitando che un newline spurio sulla seriale venga ignorato silenziosamente a causa di un comando BT.
- `checkCommandChannelLine(level, msg, size)` (build con autenticazione) controlla i canali di comando che non hanno un record di sessione — la console UART0 e il client USB CDC device mantengono il proprio `level`. Un `pwd=` su un comando ESP imposta il livello (una password errata assegna guest); su un'altra riga può solo eseguire l'accesso come guest. La riga viene rifiutata quando il livello è guest e non si tratta di un comando ESP. Vedi [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) §2.2.
- **Echo di debug seriale** delle righe CNC (quando la seriale non è il client di output): i report di stato `<…>` dal client socket / WebSocket non vengono ripetuti (arrivano ogni ~200 ms), tranne la risposta a un `?` digitato sulla console seriale nell'ultimo secondo; una fine di riga isolata viene saltata solo se segue una riga saltata (FluidNC invia `\r\n`, diviso in due dal trasporto).
- `ESP3DClientType::usb_cdc_device` (18) è il client nativo USB CDC device (`ESP3D_USB_CDC_DEVICE_FEATURE`): `dispatch()` instrada verso `usbCdcDeviceClient.process()` e rifiuta il messaggio quando il client non è avviato.

#### Panoramica degli intervalli di comandi

| Intervallo | Area |
|-------|------|
| ESP0 | Aiuto / elenco comandi |
| ESP100–ESP115 | Configurazione di radio e rete (STA / AP, IP, hostname, modalità radio, `[ESP109]` nuovo accesso STA dalla fallback di configurazione) |
| ESP120–ESP135 | HTTP, server socket, client CNC-over-IP (socket TCP / WebSocket) |
| ESP140 | Ora / NTP |
| ESP160–ESP190 | Server WebSocket, fotocamera, WebDAV |
| ESP200–ESP216 | Scheda SD, sensore, output di stato dello schermo, snapshot del display |
| ESP250–ESP290 | Suono, luminosità, orientamento, tema, ritardo |
| ESP300–ESP301 | Script Lua (esecuzione, stato / controllo) |
| ESP400–ESP460 | Impostazioni, scansione AP, stato (`[ESP420]`, incl. variante di build), pool di memoria LVGL, `[ESP444]` RESET / RESTART / FACTORY (avvio dell'app di fabbrica), discovery di ESP3D e CNC-over-IP (mDNS), lingua dell'interfaccia |
| ESP500–ESP555 | Autenticazione / password |
| ESP600–ESP610 | Notifiche push |
| ESP700–ESP800 | File system flash / SD / globali, streaming dei file e relativi script, versione del firmware |
| ESP900–ESP950 | Seriale e seriale USB, buzzer, client nativo USB CDC device (`[ESP935]`), client di output predefinito (`[ESP950]`, incl. `USB-OTG` / `USB-CDC`) |

> Le implementazioni dei singoli comandi si trovano in [esp3d_commands.md](esp3d_commands.md).

#### Istanza globale

```cpp
extern ESP3DCommands esp3dCommands;
```

### esp3d_hal / Esp3dTimout — Astrazione hardware

**File:** `main/core/includes/esp3d_hal.h`

Lo namespace `esp3d_hal` racchiude le primitive di timing di FreeRTOS, così che il resto del firmware non chiami direttamente le API dei tick di ESP-IDF.

| Funzione / Classe | Descrizione |
|-----------------|-------------|
| `esp3d_hal::millis()` | Millisecondi dall'avvio (`int64_t`) |
| `esp3d_hal::micros()` | Microsecondi dall'avvio (`int64_t`) |
| `esp3d_hal::seconds()` | Secondi dall'avvio (`int64_t`) |
| `esp3d_hal::getEfuseMac()` | Indirizzo MAC univoco a 64 bit del chip |
| `esp3d_hal::wait(ms)` | Attesa bloccante — minimo `ESP3D_MINIMAL_WAIT` (10 ms = 1 tick FreeRTOS a 100 Hz). `wait(0)` = puro `taskYIELD()`. Un valore inferiore a un tick produce solo una yield e registra un errore (tripwire) |
| `esp3d_hal::resetReason()` | Motivo leggibile dell'ultimo reset (accensione, pin esterno, riavvio software, PANIC, watchdog di interrupt/task/altro, deep sleep, BROWNOUT, SDIO). Registrato all'avvio e riportato dal debug `[ESP420]`, per distinguere un problema di cavo o di alimentazione da un crash o da un watchdog |
| `Esp3dTimout` | Oggetto timeout RAII |

#### `Esp3dTimout`

```cpp
class Esp3dTimout final {
public:
    Esp3dTimout(int64_t timeout);   // timeout in milliseconds
    bool isTimeout();               // true if elapsed > timeout
    void reset();                   // restart the timer
};
```

**Utilizzo tipico:**

```cpp
Esp3dTimout t(5000); // 5-second timeout
while (!t.isTimeout()) {
    if (done()) { break; }
    esp3d_hal::wait(ESP3D_MINIMAL_WAIT);
}
```

#### Costanti di attesa

| Costante | Valore | Significato |
|----------|-------|---------|
| `ESP3D_MINIMAL_WAIT` | 10 ms | Sleep reale più breve (1 tick FreeRTOS) |
| `ESP3D_ONLY_YIELD` | 0 ms | Yield puro — nessun ritardo, nessun feed IDLE |

---

### Utilità LVGL — Snapshot e controllo dei timer

**File:** `main/core/esp3d_lvgl.cpp`, `main/core/includes/esp3d_lvgl.h`

Queste utilità collegano il motore di visualizzazione LVGL al resto del firmware per due esigenze specifiche: **mettere in pausa tutti i timer LVGL** prima di una cattura dello schermo e **catturare uno snapshot a schermo intero** su un file SD.

> ⚠️ Tutte le operazioni LVGL vengono eseguite sul **Core 1** nell'ambito della task LVGL. Queste utilità non devono mai essere chiamate da una ISR ad alta frequenza o da una task non LVGL senza una sincronizzazione adeguata.

#### Gestione dei timer

| Funzione | Descrizione |
|----------|-------------|
| `lv_timer_pause_all()` | Itera tutti i timer LVGL attivi e mette in pausa ciascuno; salva i relativi handle (fino a `MAX_TRACKED_TIMERS = 32`). Idempotente: è possibile chiamarlo anche quando i timer sono già in pausa. |
| `lv_timer_resume_all()` | Riavvia solo i timer messi in pausa dalla chiamata precedente; valida ciascun handle con `lv_timer_is_valid()` prima di riavviarli. |
| `lv_timer_is_valid(timer)` | Scorre la lista dei timer LVGL per verificare che un handle sia ancora attivo. |

#### Funzione Snapshot (`ESP3D_SNAPSHOT_FEATURE`)

Una macchina a stati protetta da un mutex cattura i pixel di ogni callback di flush LVGL in un file binario su SD:

```mermaid
stateDiagram-v2
    [*] --> Uninitialised
    Uninitialised --> Ready: esp3d_snapshot_init()
    Ready --> Capturing: esp3d_snapshot(filename)
    Capturing --> Ready: cattura completata / errore / annullamento
    Ready --> [*]: esp3d_snapshot_deinit()

    state Capturing {
        [*] --> Phase1_Prepare: aprire il file SD, scrivere l'intestazione
        Phase1_Prepare --> Phase2_Config: impostare expected_pixels, ongoing=true
        Phase2_Config --> Phase3_Capture: lv_obj_invalidate + lv_refr_now
        Phase3_Capture --> Phase4_Finalise: tutti i pixel catturati o timeout (5 s)
        Phase4_Finalise --> [*]: chiudere il file, azzerare lo stato
    }
```

**Formato del file (`raw_header_t`):**

```c
typedef struct {
    char     signature[4];  // "E3D\0"
    uint32_t width;         // horizontal resolution
    uint32_t height;        // vertical resolution
    uint32_t format;        // 0 = RGB565, 1 = RGB888
    uint32_t reserved;
} __attribute__((packed)) raw_header_t;
```

I dati dei pixel seguono l'intestazione come pixel grezzi impacchettati (2 byte/pixel per RGB565, 4 byte/pixel per RGB888). Gli strumenti di conversione in `tools/images_converter/` possono trasformarli in PNG.

> **Anomalia nota di LVGL:** con il driver ILI9341 con `LV_COLOR_DEPTH == 16`, `sizeof(lv_color_t)` restituisce 3 byte (valore errato). Il codice dello snapshot forza `bytes_per_pixel = 2` per RGB565. Da ricontrollare a ogni aggiornamento di LVGL.

| API | Descrizione |
|-----|-------------|
| `esp3d_snapshot_init()` | Creazione una tantum del mutex |
| `esp3d_snapshot(filename)` | Avvia la cattura; blocca fino al completamento o al timeout |
| `esp3d_snapshot_is_active()` | Da interrogare dagli altri task |
| `esp3d_snapshot_abort()` | Annulla una cattura in corso |
| `esp3d_snapshot_deinit()` | Libera il mutex |
| `esp3d_snapshot_estimate_size()` | Calcola la dimensione prevista del file prima della cattura |

---

### Cronologia dei messaggi di sistema

**File:** `main/core/esp3d_system_message_history.cpp`, `main/core/includes/esp3d_system_message_history.h`

Un buffer circolare thread-safe (max 20 voci) di messaggi diagnostici locali della pulsantiera, distinto dai messaggi del firmware CNC. Usato dall'interfaccia per mostrare avvisi di avvio, errori di caricamento delle risorse ed errori di personalizzazione del tema.

#### Tipi di messaggio

```cpp
enum class ESP3DSystemMessageType : uint8_t {
    info    = 0,
    warning = 1,
    error   = 2
};

struct ESP3DSystemMessage {
    ESP3DSystemMessageType type;
    std::string content;
};
```

#### API

| Funzione | Descrizione |
|----------|-------------|
| `esp3d_system_message_add(type, content)` | Aggiunge al buffer circolare; notifica l'interfaccia tramite `ESP3DValues` |
| `esp3d_system_message_clear()` | Svuota il buffer; azzera il valore dell'interfaccia |
| `esp3d_system_message_get_history()` | Restituisce una **copia istantanea** sotto lock — non iterare mai direttamente la deque attiva |
| `esp3d_system_message_hook_log_errors()` | Registra una hook `esp3d_log`: ogni chiamata a `esp3d_log_e()` in qualsiasi punto del firmware viene automaticamente inoltrata qui come messaggio `error` |

I fallimenti di allocazione vengono assorbiti: `std::bad_alloc` su `push_back` o sulla copia istantanea viene catturato e soltanto conteggiato (`s_drop_count`). Il percorso di aggiunta non scrive nulla nel log di per sé — viene eseguito dalla hook degli errori di log mentre il mutex del log è detenuto, quindi chiamare `esp3d_log` lì causerebbe un auto-deadlock.

#### Integrazione con ESP3DValues

Ogni operazione `add` / `clear` chiama:

```cpp
esp3dXValues.set_value(ESP3DValuesIndex::local_message_history, content);
```

Questo attiva qualsiasi sottoscrittore dell'interfaccia (ad es. la schermata di stato del firmware) senza polling. Il mutex che protegge il ring buffer **non è mai tenuto** durante la chiamata a `set_value()` — il sistema Values ha il proprio lock e un lock nidificato causerebbe un deadlock.

```mermaid
flowchart LR
    AnyModule -->|"esp3d_log_e(...)"| LogEngine["esp3d_log"]
    LogEngine -->|"onLogHook(ERROR, msg)"| SysHistory["Cronologia dei messaggi di sistema\n(buffer circolare, max 20)"]
    SysHistory -->|"set_value(local_message_history)"| Values["ESP3DValues\n(observable)"]
    Values -->|"callback di sottoscrizione"| UIScreen["Schermata di stato del firmware\n/ qualsiasi sottoscrittore"]
```

> Vedi [esp3d_log.md](esp3d_log.md) per l'API di registrazione degli hook. Vedi [values.md](values.md) per il sistema osservabile.

---

### esp3d_string — Utilità per le stringhe

**File:** `main/core/esp3d_string.cpp`

Una raccolta di funzioni di supporto usate in tutto il firmware per la formattazione e la manipolazione delle stringhe. Tutte le funzioni che restituiscono puntatori usano **buffer statici `thread_local`**: i puntatori restituiti restano validi finché la stessa funzione non viene chiamata di nuovo **dallo stesso thread**. Non conservare mai questi puntatori tra task diversi o oltre una seconda chiamata.

#### Funzioni

| Funzione | Descrizione |
|----------|-------------|
| `set_precision(str, precision)` | Formatta una stringa float con `N` cifre decimali |
| `str_replace(str, old, new)` | Sostituisce tutte le occorrenze di una sottostringa |
| `str_trim(str)` | Rimuove gli spazi iniziali e finali |
| `str_toUpperCase(str*)` | Conversione in maiuscolo sul posto (`std::string`) |
| `str_toLowerCase(str*)` | Conversione in minuscolo sul posto (`std::string`) |
| `formatBytes(bytes)` | Stringa della dimensione in formato leggibile (`B`, `KB`, `MB`, `GB`) |
| `urlDecode(text)` | Decodifica percentuale di una stringa URL |
| `urlEncode(text)` | Codifica percentuale di una stringa URL |
| `endsWith(str, endpart)` | Verifica del suffisso |
| `startsWith(str, startPart)` | Verifica del prefisso |
| `getContentType(filename)` | Associa l'estensione del file al tipo MIME |
| `find(str, sub, start)` | Ricerca della sottostringa in avanti |
| `rfind(str, sub, start)` | Ricerca della sottostringa all'indietro |
| `getPathFromString(str)` | Estrae il percorso della directory (rimuove il nome del file) |
| `getFilenameFromString(str)` | Estrae il nome del file (gestisce il `/` finale) |
| `getTimeString(time, isGMT)` | Formatta `time_t` come RFC 1123 (GMT) o ISO 8601 (locale) |
| `generateUUID(seed)` | Genera un UUID pseudo-casuale di 36 caratteri |
| `expandString(s, formatspace)` | Espande le macro `%ESP_IP%`, `%ESP_NAME%`, `%ESP_DATETIME%` |
| `char_toUpperCase(char*)` | Conversione in maiuscolo sul posto (stringa C) |

#### Modello di sicurezza dei thread

```mermaid
flowchart TD
    TaskA["Task A\nChiama str_trim()"] --> TLSA["buffer thread_local A"]
    TaskB["Task B\nChiama str_trim()"] --> TLSB["buffer thread_local B"]
    TLSA -.->|"Indipendente"| TLSB
```

Ogni task FreeRTOS ha la propria copia di ogni buffer `thread_local`. Due task possono chiamare lo stesso helper in modo concorrente senza race condition. All'interno di un task, una seconda chiamata **sovrascrive** il risultato precedente.

> ⚠️ Le operazioni su `std::string` in queste utility possono generare `std::bad_alloc` in caso di esaurimento dell'heap. Tutte le funzioni intercettano questa eccezione e restituiscono un fallback sicuro (di solito l'input originale), nel rispetto dei [Vincoli di memoria](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) del progetto.

---

## Grafico delle dipendenze tra i componenti

```mermaid
graph TD
    ESP3DX --> ESP3DSettings
    ESP3DX --> ESP3DClient
    ESP3DX --> ESP3DCommands
    ESP3DX --> LvglUtils["utilità esp3d_lvgl"]
    ESP3DX --> SysMsg["Cronologia dei messaggi di sistema"]

    ESP3DCommands --> ESP3DSettings
    ESP3DCommands --> ESP3DClient
    ESP3DCommands --> StringUtils["esp3d_string"]

    ESP3DClient --> ESP3DMessage

    SysMsg --> Values["ESP3DValues\n(modulo values)"]
    SysMsg --> LogEngine["esp3d_log"]

    LvglUtils --> HAL["esp3d_hal"]
    LvglUtils --> SDCard["esp3d_sd\n(scrittura snapshot)"]

    ESP3DJsonSettings --> FlashFS["File system flash"]
    ESP3DSettings --> NVS[("NVS Flash")]

    StringUtils --> HAL
    StringUtils -.->|"opzionale"| WiFi["ESP3DWifiClient\n(espansione IP/hostname)"]
    StringUtils -.->|"opzionale"| Time["TimeService\n(datetime esteso)"]

    subgraph External
        NVS
        FlashFS
        SDCard
        Values
        LogEngine
        WiFi
        Time
    end
```

---

## Sequenza di inizializzazione

```mermaid
sequenceDiagram
    participant main as app_main
    participant X as ESP3DX::begin()
    participant S as ESP3DSettings
    participant J as ESP3DJsonSettings
    participant V as ESP3DValues
    participant C as ESP3DCommands
    participant T as Trasporti
    participant UI as LVGL / UIManager
    participant H as Cronologia messaggi di sistema

    main->>X: begin()
    X->>S: isValidSettingsNvs() / checkSchemaVersion()
    alt Schema non valido o primo avvio
        S->>S: reset() → scrive tutti i valori predefiniti + versione dello schema
    end
    X->>J: (pronto - inizializzazione pigra al primo utilizzo)
    X->>V: inizializzare gli slot di valore
    X->>UI: avviare il task LVGL (Core 1)
    UI->>H: esp3d_system_message_hook_log_errors() (in UIManager::initialize)
    X->>T: esp3dXstream.begin() - client di output + host gcode
    X->>T: esp3dXnetwork.begin() - trasporti WiFi / BT
    X-->>main: successo
```

`ESP3DCommands` è un'istanza globale senza uno step di avvio esplicito. L'ordine completo, con i servizi opzionali, è descritto in [ESP3DX — Bootstrap](#esp3dx--bootstrap).

---

## Flusso di dati del Message Bus

```mermaid
flowchart TD
    Serial["Task RX seriale\n(Core 0)"] -->|"ESP3DMessage*"| SerialClient["ESP3DSerialClient\nCoda RX"]
    BT["Task RX seriale BT\n(Core 0)"] -->|"ESP3DMessage*"| BTClient["ESP3DBTSerialClient\nCoda RX"]
    HTTP["Gestore HTTP\n(httpd task)"] -->|"ESP3DMessage*"| Commands

    SerialClient -->|"popRx()"| Commands["ESP3DCommands::process()"]
    BTClient -->|"popRx()"| Commands

    Commands -->|"is_esp_command → esegui"| Handler["Gestore ESPxxx"]
    Commands -->|"comando non esp → inoltro"| GCodeHost["Servizio host GCode"]

    Handler -->|"dispatch() → priorità normale"| TargetTX["Client di destinazione\nCoda TX (indietro)"]
    Handler -->|"dispatch() → priorità alta"| TargetTXFront["Client di destinazione\nCoda TX (fronte)"]

    TargetTX --> TX["Task TX di trasporto\n→ uscita fisica"]
    TargetTXFront --> TX
```

---

## Flusso del sistema di impostazioni

```mermaid
flowchart TD
    Boot["Avvio / ESP3DX::begin()"] -->|"isValidSettingsNvs()"| NVS[("NVS Flash")]
    NVS -->|"schema OK"| Ready["Impostazioni pronte"]
    NVS -->|"schema non corrispondente\o mancante"| Reset["reset()\nscrive tutti i valori predefiniti"]
    Reset --> NVS

    UIScreen["Schermata impostazioni LVGL"] -->|"[ESP401] key=... val=..."| Commands["ESP3DCommands\ngestore ESP401"]
    Commands -->|"isValidXxxSetting()"| Validate{"Valido?"}
    Validate -->|"No"| ErrResp["Risposta di errore"]
    Validate -->|"Sì"| Write["writeXxx(index, value)"]
    Write -->|"mutex lock → nvs_set + nvs_commit → mutex unlock"| NVS

    SD["File di aggiornamento SD\n(esp3d.ini)"] -->|"analizza INI"| JsonSettings["ESP3DJsonSettings"]
    JsonSettings -->|"findSettingByIni(section, key)"| Settings["ESP3DSettings"]
    Settings -->|"writeXxx()"| NVS
```

---

## Flusso di cattura dello snapshot

```mermaid
sequenceDiagram
    participant CMD as Handler ESP216
    participant Snap as esp3d_snapshot()
    participant LVGL as Callback di flush LVGL
    participant SD as Scheda SD

    CMD->>Snap: esp3d_snapshot("/sd/snap.raw")
    Snap->>Snap: Acquisire il mutex
    Snap->>SD: Aprire il file, scrivere raw_header_t
    Snap->>Snap: Impostare ongoing=true, rilasciare il mutex
    Snap->>LVGL: lv_obj_invalidate + lv_refr_now
    loop Ogni chiamata di flush (righe di pixel)
        LVGL->>SD: fwrite dei dati dei pixel
        LVGL->>Snap: Incrementare captured_pixels
    end
    Snap->>Snap: Attendere finché captured_pixels == expected (timeout 5 s)
    Snap->>Snap: Acquisire il mutex, ongoing=false
    Snap->>SD: fclose
    Snap->>Snap: rilascia mutex
    Snap-->>CMD: true (successo) / false (errore/timeout)
```

---

## Vincoli di memoria e thread-safety

| Aspetto | Implementazione |
|---------|----------------|
| Atomicità della scrittura NVS | `pthread_mutex_t` in `ESP3DSettings` — non ricorsivo, tenuto solo durante `set + commit` o `reset()` |
| Accesso alla coda dei messaggi | `pthread_mutex_t*` per client, per entrambe le code RX e TX |
| Cronologia dei messaggi di sistema | `pthread_mutex_t` — mai tenuto mentre si chiama `esp3dXValues.set_value()` |
| Stato del parsing delle impostazioni JSON | `pthread_mutex_t` per l'intera durata di `readString` / `writeString` |
| Stato dello snapshot | Mutex FreeRTOS `SemaphoreHandle_t` — timeout di 1 secondo in acquisizione |
| Utility per le stringhe | Buffer statici `thread_local` — una copia per task FreeRTOS, nessuna condivisione |
| `std::string` nei percorsi critici | Evitati o avvolti in `try/catch(std::bad_alloc)` con fallback sicuro |
| Operazioni LVGL | Devono essere eseguite solo nel task LVGL del **Core 1**; non chiamarle mai dal Core 0 o da ISR |
| Allocazione dinamica | Controlli dell'heap necessari — nel caso peggiore ~10 KB disponibili in modalità BT |

> Vedi [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per il playbook completo sulla frammentazione dell'heap.

---

## Riferimento dei tipi principali

| Tipo | Header | Scopo |
|------|--------|---------|
| `ESP3DX` | `esp3d_x.h` | Radice del ciclo di vita del firmware |
| `ESP3DSettings` | `esp3d_settings.h` | Accesso alle impostazioni NVS |
| `ESP3DSettingIndex` | `esp3d_settings.h` | Identificatori di impostazione tipizzati |
| `ESP3DSettingDescription` | `esp3d_settings.h` | Metadati per impostazione |
| `ESP3DJsonSettings` | `esp3d_json_settings.h` | Parser di configurazione INI/JSON |
| `ESP3DClient` | `esp3d_client.h` | Classe base della coda dei messaggi |
| `ESP3DMessage` | `esp3d_client.h` | Veicolo dei messaggi |
| `ESP3DMessageType` | `esp3d_client.h` | `head/core/tail/unique` |
| `ESP3DMessagePriority` | (tipi client) | `normal/high` |
| `ESP3DCommands` | `esp3d_commands.h` | Router dei comandi `[ESP...]` |
| `Esp3dTimout` | `esp3d_hal.h` | Utility di timeout RAII |
| `raw_header_t` | `esp3d_lvgl.h` | Header del file snapshot |
| `ESP3DSystemMessage` | `esp3d_system_message_history.h` | Record di messaggio di diagnostica |
| `ESP3DSystemMessageType` | `esp3d_system_message_history.h` | `info/warning/error` |
| `ESP3DParseError` | `esp3d_json_settings.h` | Codici di errore di parsing JSON |

---

## Documentazione correlata

| Documento | Relazione |
|----------|-------------|
| [entry_point.md](entry_point.md) | Chiama `ESP3DX::begin()` — avvio del firmware |
| [esp3d_commands.md](esp3d_commands.md) | Implementa i gestori dei comandi `ESP0`–`ESP950` |
| [esp3d_log.md](esp3d_log.md) | Infrastruttura di logging; `esp3d_core` registra un hook di errore |
| [values.md](values.md) | Sistema osservabile `ESP3DValues` — riceve le notifiche dei messaggi di sistema |
| [esp3d_activity_manager.md](esp3d_activity_manager.md) | Tracciamento delle attività, usa il flusso di messaggi `ESP3DClient` |
| [translations.md](translations.md) | Servizio di traduzione, chiamato dall'interfaccia web tramite gli helper `esp3d_string` |
| [Communication_Transports.md](Communication_Transports.md) | Tutti i trasporti derivano da `ESP3DClient` |
| [ui_core.md](ui_core.md) | L'interfaccia web LVGL usa le utility di snapshot e timer di questo modulo |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Vincoli di heap/frammentazione che stabiliscono le regole di allocazione qui |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Livelli delle macro `esp3d_log`, backend, registrazione degli hook |
