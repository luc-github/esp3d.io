---
title: "esp3d_log — Modulo di logging"
---

# esp3d_log — Modulo di logging

`esp3d_log` (`components/esp3d_log/`) è il sott sistema di logging del firmware. Fornisce quattro macro con filtro di severità (`esp3d_log`, `esp3d_log_d`, `esp3d_log_w`, `esp3d_log_e`), un backend di output collegabile in fase di compilazione (seriale, scheda SD, UART secondaria, Telnet, WebSocket o USB CDC) e un meccanismo opzionale di hook a tempo di esecuzione che consente ad altri moduli di osservare le chiamate di log senza che `esp3d_log` debba sapere nulla di essi.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "Punti di chiamata (qualsiasi task)"
        M1["esp3d_log(...)"]
        M2["esp3d_log_d(...)"]
        M3["esp3d_log_w(...)"]
        M4["esp3d_log_e(...)"]
    end

    subgraph "components/esp3d_log/"
        GATE["Gate di livello\n(#if in fase di compilazione)"]
        CORE["esp3d_log_output()\nesp3d_log.c"]
        MUTEX["Mutex FreeRTOS\n(serializza i buffer statici)"]
        FORMAT["Formato:\nprefisso + timestamp\nheader [file:line] func()\nsuddivisione in più righe"]
        HOOKS["Dispatch degli hook\n(fino a 2 hook)"]
        BACKEND_IF["esp3d_log_backend_t\nesp3d_log_backend.h"]
    end

    subgraph "Backend (selezione in fase di compilazione)"
        B0["Serial (0)\ncomponents/esp3d_log/backends/\nesp3d_log_serial.c"]
        B1["SD card (1)\nmain/modules/log/sd/\nesp3d_log_sd_backend.cpp"]
        B2["UART secondaria (2)\nmain/modules/log/uart2/\nesp3d_log_uart2_backend.cpp"]
        B3["Telnet (3)\nmain/modules/log/telnet/\nesp3d_log_telnet_backend.cpp"]
        B4["WebSocket (4)\nmain/modules/log/websocket/\nesp3d_log_websocket_backend.cpp"]
    end

    subgraph Consumatori di hook
        H1["esp3d_system_message_history\n(errori → schermata di stato dell'interfaccia)"]
    end

    M1 & M2 & M3 & M4 --> GATE
    GATE -->|ESP3D_LOG >= livello| CORE
    GATE -->|livello troppo basso| NOOP["(escluso in fase di compilazione - costo zero)"]
    CORE --> MUTEX
    MUTEX --> FORMAT
    FORMAT --> HOOKS
    FORMAT --> BACKEND_IF
    HOOKS --> H1
    BACKEND_IF --> B0 & B1 & B2 & B3 & B4
```

---

## Struttura dei file del modulo

```
components/esp3d_log/
├── esp3d_log.h                         # Public API: macros, levels, hook interface
├── esp3d_log.c                         # Core: esp3d_log_output(), mutex, hook dispatch
├── esp3d_log_backend.h                 # Backend interface (esp3d_log_backend_t)
├── CMakeLists.txt                      # Backend selection; -u linker flag for backends 1–5
└── backends/
    └── esp3d_log_serial.c              # Serial backend (built inside this component)

main/modules/log/                       # App-dependent backends (added by main/CMakeLists.txt)
├── sd/
│   └── esp3d_log_sd_backend.cpp        # Backend 1: SD card (async, RAM buffer + writer task, 1 MB rotation)
├── uart2/
│   └── esp3d_log_uart2_backend.cpp     # Backend 2: secondary UART (board-config gated)
├── telnet/
│   └── esp3d_log_telnet_backend.cpp    # Backend 3: reuses esp3dSocketServer
├── websocket/
│   └── esp3d_log_websocket_backend.cpp # Backend 4: reuses esp3dWsServerDataService
└── usb_cdc/
    └── esp3d_log_usb_cdc_backend.cpp   # Backend 5: native USB CDC #1 (a14)
```

---

## Macro di log

Quattro macro costituiscono l'API pubblica completa per il logging:

```c
esp3d_log(format, ...)     // verbose  — level ALL     (4)
esp3d_log_d(format, ...)   // debug    — level DEBUG   (3)
esp3d_log_w(format, ...)   // warning  — level WARNING (2)
esp3d_log_e(format, ...)   // error    — level ERROR   (1)
```

Tutte condividono la stessa firma di `printf`, sono dichiarate in `esp3d_log.h` e passano da `esp3d_log_output()`. Gli alias precedenti `esp3d_log_error()` e `esp3d_log_warning()` esistono come wrapper sottili rispettivamente di `esp3d_log_e` e `esp3d_log_w`.

> **`%llu` / `%llx` non sono supportate** dal printf nanolib di ESP-IDF per impostazione predefinita. Usa la macro di supporto `U64_STR(x)` per formattare un `uint64_t` come stringa:
> ```c
> esp3d_log("Free heap: %s bytes", U64_STR(esp_get_free_heap_size()));
> ```

### Filtraggio del livello (a tempo di compilazione)

Ogni macro viene compilata solo quando la costante `ESP3D_LOG` della build raggiunge o supera il livello richiesto; altrimenti si espande a nulla — la stringa di formato non viene mantenuta e il costo a runtime è nullo.

| Valore di `ESP3D_LOG` | Macro attive |
|---|---|
| `0` (`NONE`) | nessuna — tutte e quattro compilano a nulla |
| `1` (`ERROR`) | solo `esp3d_log_e` |
| `2` (`WARNING`) | `esp3d_log_e`, `esp3d_log_w` |
| `3` (`DEBUG`) | `esp3d_log_e`, `esp3d_log_w`, `esp3d_log_d` |
| `4` (`ALL`) | tutte e quattro, incluse `esp3d_log` (verbose) |

```mermaid
graph LR
    L4["ESP3D_LOG=4 (TUTTI)"]    --> A["esp3d_log ✓"]    & B["esp3d_log_d ✓"]    & C["esp3d_log_w ✓"]    & D["esp3d_log_e ✓"]
    L3["ESP3D_LOG=3 (DEBUG)"]  --> A2["esp3d_log ✗"]   & B2["esp3d_log_d ✓"]   & C2["esp3d_log_w ✓"]   & D2["esp3d_log_e ✓"]
    L1["ESP3D_LOG=1 (ERRORI)"]  --> A3["esp3d_log ✗"]   & B3["esp3d_log_d ✗"]   & C3["esp3d_log_w ✗"]   & D3["esp3d_log_e ✓"]
    L0["ESP3D_LOG=0 (NESSUNO)"]   --> A4["esp3d_log ✗"]   & B4["esp3d_log_d ✗"]   & C4["esp3d_log_w ✗"]   & D4["esp3d_log_e ✗"]
```

### Convenzione del progetto (vedi anche `CLAUDE.md`)

- **`esp3d_log(...)`** — lasciato sempre nel codebase per la tracciabilità a lungo termine, ma inattivo a meno che `ESP3D_LOG=4`. Non rimuovere queste chiamate.
- **`esp3d_log_d(...)`** — solo per debug, temporaneo. Quando si indaga su un'area specifica, rinominare le chiamate `esp3d_log(` pertinenti in `esp3d_log_d(` (oppure aggiungere nuove chiamate `_d`) in modo che appaiano al livello 3. Rinominarle di nuovo in `esp3d_log(` una volta terminato.
- **`esp3d_log_w` / `esp3d_log_e`** — avvisi/errori reali, sempre compilati in entrambi i profili distribuiti.

### Regola delle parentesi graffe (critica)

Poiché le macro possono compilare in nulla, usarle senza parentesi graffe in una condizione crea un `if` sospeso quando il logging viene rimosso:

```c
// WRONG — becomes "if (cond) ;" in production
if (cond)
    esp3d_log("value=%d", x);

// CORRECT
if (cond) {
    esp3d_log("value=%d", x);
}
```

Vedi la sezione "Control Flow Syntax Rules" di `CLAUDE.md` per i dettagli completi.

---

## Opzioni di configurazione

Tutte le opzioni sono define del preprocessor C. Vengono impostate tramite `add_compile_options()` in `cmake/dev_tools.cmake` (vedi [Configurazione della build](#configurazione-della-build)) e hanno valori predefiniti protetti da `#ifndef` in `esp3d_log.h`.

| Define | Predefinito | Descrizione |
|---|---|---|
| `ESP3D_LOG` | *(deve essere impostato)* | Livello di log attivo: 0–4. |
| `ESP3D_LOG_BACKEND` | `0` (seriale) | Destinazione dell'output. Vedi [Backend](#backend). |
| `ESP3D_LOG_PREFIX` | `";"` | Stringa anteposta a ogni riga di output. Il valore predefinito `";"` fa sembrare le righe dei commenti G-code — se la stessa UART è condivisa con il controller CNC, il firmware di destinazione le ignora. Imposta `""` per disabilitarlo. |
| `ESP3D_LOG_TIMESTAMP` | `0` | Quando vale `1`, antepone `[+SSSSs.MMM]` (secondi.millisecondi dall'avvio) prima di ogni riga. |
| `ESP3D_LOG_BUFFER_SIZE` | `512` | Numero massimo di byte in una riga di log formattata (buffer statico). Aumentalo se i messaggi vengono troncati; controlla il budget di DRAM — vedi [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md). |
| `DISABLE_COLOR_LOG` | *(non impostato = colori attivi)* | Quando vale `1`, sostituisce le sequenze di escape colore ANSI con tag semplici `[LOG]`/`[ERR]`/`[WNG]`/`[DBG]` per i terminali che non gestiscono i colori ANSI. |

---

## Configurazione della build

`cmake/dev_tools.cmake` controlla il profilo attivo tramite l'opzione CMake `PROD_BUILD`:

```bash
python tools/build_scripts/build_mgr.py <variant>        # PROD_BUILD=ON (default)
python tools/build_scripts/build_mgr.py <variant> --dev  # PROD_BUILD=OFF
```

| Impostazione | `PROD_BUILD=ON` (predefinito) | `PROD_BUILD=OFF` (`--dev`) |
|---|---|---|
| `ESP3D_LOG` | **0** (disabilitata) | **3** (debug + warning + error) |
| `DISABLE_COLOR_LOG` | 1 | 1 |
| `ESP3D_LOG_TIMESTAMP` | *(predefinito nell'header: 0)* | **1** |
| `ESP3D_LOG_BACKEND` | *(predefinito nell'header: 0/seriale)* | 0 (seriale) |
| `ESP3D_LOG_BUFFER_SIZE` | *(predefinito nell'header: 512)* | 512 |

> **Build di produzione** (`PROD_BUILD=ON`) impostano `ESP3D_LOG=0`: tutte e quattro le macro vengono compilate come nulla, overhead di runtime pari a zero. Per abilitare l'output dettagliato di `esp3d_log()` durante lo sviluppo, modifica `set(ESP3D_LOG_LEVEL 3)` in `set(ESP3D_LOG_LEVEL 4)` nel ramo `else()` di `cmake/dev_tools.cmake` (riguarda solo le build `--dev`).

---

## Formato dell'output

Ogni chiamata a `esp3d_log_output()` assembla la riga nell'ordine seguente:

```
<PREFIX><TIMESTAMP><COLOR>[filename:line] function(): <message><COLOR_RESET>\n
```

**Esempio** (con `ESP3D_LOG_PREFIX=";"`, `ESP3D_LOG_TIMESTAMP=1`, `DISABLE_COLOR_LOG=1`):

```
;[+0042.318] [esp3d_serial_client.cpp:127] begin(): Serial transport initialized
```

### Tag di colore

| Livello | Colore ANSI | Tag semplice (`DISABLE_COLOR_LOG=1`) |
|---|---|---|
| ALL (dettagliato) | Ciano `\e[0;36m` | `[LOG]` |
| ERROR | Rosso `\e[0;31m` | `[ERR]` |
| WARNING | Giallo in grassetto `\e[1;33m` | `[WNG]` |
| DEBUG | Magenta in grassetto `\e[1;95m` | `[DBG]` |

### Messaggi multiriga

Se la stringa di formato contiene `\n` o `\r`, `esp3d_log_output()` la divide su quei caratteri. La prima sotto-riga riceve l'intestazione completa `[file:line] func():`; le sotto-righe successive vengono rientrate alla stessa larghezza per allinearle visivamente:

```
;[+0042.319] [esp3d_socket_client.cpp:88] connect(): Resolving host: 192.168.1.100
;                                                      port: 8080
;                                                      timeout: 5000 ms
```

### Sicurezza dei thread

`esp3d_log_output()` usa un mutex di FreeRTOS (`s_log_mutex`) creato da `esp3d_log_init()`. Tutti i buffer di formattazione statici (`msg_buf`, `header_buf`, `indent_buf`, `line_buf`) sono protetti da questo mutex, quindi le chiamate di log concorrenti provenienti da più task (ad esempio il task LVGL sul Core 1 e `esp3d_serial_rx_task` sul Core 0) vengono serializzate in modo sicuro. Se il mutex non può essere acquisito entro 200 ms, la riga viene **scartata silenziosamente** invece di bloccare.

Le chiamate effettuate prima di `esp3d_log_init()` (avvio iniziale, prima dello scheduler) vengono eseguite senza contesa: il controllo sul mutex viene saltato quando `s_log_mutex` è ancora `NULL`.

---

## Backend

Per ogni build è attivo un solo backend, selezionato tramite `ESP3D_LOG_BACKEND` in fase di compilazione. Ogni backend implementa la stessa interfaccia a quattro funzioni definita in `esp3d_log_backend.h`:

```c
typedef struct {
    void (*init)(void);                       // called once from esp3d_log_init()
    void (*write)(const char *data, int len); // called per formatted line
    void (*flush)(void);                      // called after each write()
    void (*deinit)(void);                     // release resources
} esp3d_log_backend_t;

// Provided by exactly one backend source file (linked at compile time):
const esp3d_log_backend_t *esp3d_log_get_backend(void);
```

### Panoramica della selezione del backend

```mermaid
graph TD
    subgraph "components/esp3d_log/ (libreria del componente)"
        CORE2["esp3d_log.c\nchiamate di esp3d_log_init()\nesp3d_log_get_backend()"]
    end

    subgraph "Selezione a tempo di compilazione (Valore di ESP3D_LOG_BACKEND)"
        S0{"0 - Seriale"}
        S1{"1 - Scheda SD"}
        S2{"2 - UART2"}
        S3{"3 - Telnet"}
        S4{"4 - WebSocket"}
        S5{"5 - USB CDC"}
    end

    subgraph "File oggetto del backend"
        F0["backends/esp3d_log_serial.c\nin questo componente\n(nessuna dipendenza dall'app)"]
        F1["main/modules/log/sd/\nesp3d_log_sd_backend.cpp\n(in libmain.a)"]
        F2["main/modules/log/uart2/\nesp3d_log_uart2_backend.cpp\n(in libmain.a)"]
        F3["main/modules/log/telnet/\nesp3d_log_telnet_backend.cpp\n(in libmain.a)"]
        F4["main/modules/log/websocket/\nesp3d_log_websocket_backend.cpp\n(in libmain.a)"]
        F5["main/modules/log/usb_cdc/\nesp3d_log_usb_cdc_backend.cpp\n(in libmain.a)"]
    end

    CORE2 --> S0 & S1 & S2 & S3 & S4 & S5
    S0 --> F0
    S1 --> F1
    S2 --> F2
    S3 --> F3
    S4 --> F4
    S5 --> F5
```

### Perché i backend 1–5 risiedono in `main/`

Il componente `esp3d_log` deve restare senza dipendenze, così da poter essere incluso in qualsiasi build. I backend 1–5 dipendono da servizi di livello applicazione (`ESP3DSd`, servizi di rete, ecc.) di cui il componente non deve sapere nulla. Perciò risiedono in `main/modules/log/` e vengono aggiunti condizionalmente alla build da `main/CMakeLists.txt` — mai più di uno alla volta, poiché ciascuno fornisce la propria `esp3d_log_get_backend()` e due andrebbero in conflitto al momento del linking. In `components/esp3d_log/CMakeLists.txt` un singolo ramo (`ESP3D_LOG_BACKEND` da 1 a 5) non compila nulla nel componente; qualsiasi altro valore ricade sulla seriale con un avviso. Aggiungere un backend = estendere quell'intervallo e `main/CMakeLists.txt`.

### Il flag del linker `-u esp3d_log_get_backend`

`components/esp3d_log/CMakeLists.txt` aggiunge quanto segue ogni volta che `ESP3D_LOG_BACKEND != 0`:

```cmake
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u esp3d_log_get_backend")
```

**Questo flag è obbligatorio.** Senza di esso, i backend 1–5 non si collegano e restituiscono un errore "undefined reference to `esp3d_log_get_backend`" anche se il `.cpp` del backend compila correttamente. Causa principale: ESP-IDF collega `libmain.a` una sola volta e *prima* della libreria di questo componente. Al momento in cui viene vista la referenza di `esp3d_log.c.obj`, il linker ha già superato `libmain.a` e non la riconsidererà. Il flag `-u` forza il trattamento del simbolo come "richiesto" fin dall'inizio del link, estraendo l'oggetto da `libmain.a` indipendentemente dall'ordine di scansione: lo stesso idioma usato dai componenti di ESP-IDF (ad es. `components/esp_timer/CMakeLists.txt`).

> **Usa sempre una directory di build nuova quando cambi `ESP3D_LOG_BACKEND`.** Una directory `build/` esistente potrebbe mantenere silenziosamente il vecchio backend senza errori o avvisi.

---

### Dettagli dei backend

#### Backend 0 — Seriale (predefinito)

**File:** `components/esp3d_log/backends/esp3d_log_serial.c`  
**Stato:** Implementato. Sempre disponibile, nessuna dipendenza a livello di applicazione.

- Scrive tramite `esp_log_write(ESP_LOG_ERROR, "[ESP3D-X]", ...)` così che l'output superi il filtro dei livelli di log di ESP-IDF stesso.
- `init()` sopprime tutti gli altri tag di log di ESP-IDF (`wifi`, `sdmmc`, `vfs_fat_sdmmc`, ecc.) tramite `esp_log_level_set("*", ESP_LOG_NONE)` per mantenere la console pulita, a meno che `SHOW_ESP_LOG` non sia definito.
- `flush()` chiama `fflush(stdout)`.

#### Backend 1 — Scheda SD

**File:** `main/modules/log/sd/esp3d_log_sd_backend.cpp`
**Stato:** Implementato. Richiede `SD_CARD_SERVICE=ON` (imposto da `cmake/sanity_check.cmake`).
**Dipendenza:** `ESP3DSd` (`main/modules/filesystem/esp3d_sd.h`)

Asincrono dalla a14 (un client di log è un osservatore, non deve mai disturbare il sistema osservato):

- `write()` non si blocca mai e non tocca mai la SD: copia l'intera riga in un buffer di stream statico da 4 KB, oppure la scarta e la conta quando il buffer è pieno.
- Un task di scrittura a bassa priorità (core 0) svuota il buffer ogni 200 ms: una open / append / close per flush, con un limite per flush per mantenere breve l'occupazione della SD condivisa; riprova più tardi quando `accessFS()` segnala che la SD è occupata.
- Le righe registrate prima che la SD venga montata vengono conservate (fino alle dimensioni del buffer); ogni avvio inizia con un marcatore `===== boot (reset reason: …) =====`; le righe scartate sono segnalate nel file.
- Rotazione a 1 MB: `/esp3dlog.txt` viene rinominato `/esp3dlog.old.txt` (il precedente viene sostituito).

Dettagli e diagramma di sequenza: [logging_backends.md](logging_backends.md#backend-1--sd-card).

#### Backend 2 — UART secondaria

**File:** `main/modules/log/uart2/esp3d_log_uart2_backend.cpp`  
**Stato:** Implementato. **Nessuna scheda in questo repo definisce attualmente i pin richiesti.**

Questo backend richiede che il `board_config.h` della scheda di destinazione definisca una UART **veramente separata** dal link seriale CNC principale (`UART_PORT_IDX`):

```c
#define ESP3D_LOG_UART_PORT_IDX  UART_NUM_1   // not UART_PORT_IDX
#define ESP3D_LOG_UART_TX_PIN    GPIO_NUM_xx
#define ESP3D_LOG_UART_RX_PIN    GPIO_NUM_xx
// optional — defaults to 115200 if omitted:
#define ESP3D_LOG_UART_BAUD_RATE_BPS 115200
```

Se uno dei primi tre `define` è assente, viene generato un `#error` in fase di compilazione — non esiste un fallback verso i pin di un'altra porta.

- `init()` installa il driver UART con un buffer anulare TX di 512 byte (svuotato dall'ISR, quindi `write()` copia i dati e restituisce immediatamente) e un buffer RX di 256 byte (richiesto dal driver, mai letto — si tratta di un canale unidirezionale solo per i log).
- `write()` chiama `uart_write_bytes()`. È sicuro chiamarla da qualsiasi task, incluso LVGL.
- `flush()` è un'operazione che non fa nulla — bloccarsi su `uart_wait_tx_done()` qui fermerebbe il task che ha chiamato la funzione.

#### Backend 3 — Telnet

**File:** `main/modules/log/telnet/esp3d_log_telnet_backend.cpp`  
**Stato:** implementato. Richiede `SOCKET_SERVER_SERVICE=ON` (imposto da `cmake/sanity_check.cmake`).  
**Dipendenza:** `ESP3DSocketServer` (`main/modules/socket_server/esp3d_socket_server.h`)

Riutilizza il server console telnet/TCP grezzo già presente nel progetto invece di avviarne un secondo:

- `write()` crea un `ESP3DMessage` (`ESP3DClient::newMsg(..., ESP3DClientType::socket_server, ...)`) e lo passa a `esp3dSocketServer.process()` — lo stesso percorso seguito da qualsiasi altro testo destinato a un socket. `process()` si limita a mettere in coda (con mutex di protezione) e restituisce immediatamente, quindi è sicuro da qualsiasi task, incluso LVGL.
- Non fa nulla finché un client telnet non è effettivamente connesso (controllo tramite `isConnected()`) — nessuna dipendenza dalla rete nelle fasi iniziali del boot.
- **Protezione dalla rientranza** (`s_in_write`): `process()` stesso chiama `esp3d_log_e()` quando la coda è piena. Senza questa protezione si rientrerebbe in `write()` attraverso `esp3d_log_output()` e la ricorsione continuerebbe all'infinito con una coda permanentemente piena.

> `SOCKET_SERVER_SERVICE` e `SOCKET_CLIENT_SERVICE` (CNC-over-WiFi) sono mutuamente esclusi — il backend Telnet non può essere usato con le varianti CNC-over-WiFi-TCP.

#### Backend 4 — WebSocket

**File:** `main/modules/log/websocket/esp3d_log_websocket_backend.cpp`  
**Stato:** implementato. Richiede `WIFI_SERVICE=ON`, `WEB_SERVICES=ON` e `WS_SERVER_SERVICE=ON` insieme (imposto da `cmake/sanity_check.cmake`).  
**Dipendenza:** `ESP3DWsDataService` (`main/modules/websocket_server/esp3d_ws_data_service.h`)

Riutilizza il server WS dati esistente nello stesso modo in cui il backend Telnet riutilizza `esp3dSocketServer`:

- `write()` crea un `ESP3DMessage` (`ESP3DClient::newMsg(..., ESP3DClientType::websocket_server, ...)`) e lo passa a `esp3dWsServerDataService.process()`, che termina in `httpd_ws_send_frame_async()` — l'API `httpd` di ESP-IDF progettata esplicitamente per essere chiamata in sicurezza da qualsiasi task.
- Non fa nulla finché un client WS non è collegato (controllo tramite `isConnected()`).
- **Protezione dalla rientranza** (`s_in_write`): necessità più rigorosa che in Telnet — `process()` chiama `esp3d_log()` incondizionatamente a ogni singola invocazione (non solo in caso di errore). Senza questa protezione la primissima chiamata rientrerebbe immediatamente in `write()` e continuerebbe a recursare senza fine.

- ID di broadcast (fix a14): il messaggio viene inviato con `request_id.id = 0`; il timestamp impostato da `newMsg()` faceva sì che `process()` inviasse a un socket inesistente. Il backend Telnet ha ricevuto lo stesso fix.

> Nessuna variante PiBot distribuisce questa combinazione per impostazione predefinita — tutte le varianti WiFi usano `SOCKET_CLIENT_SERVICE`, che è mutuamente escluso con `WS_SERVER_SERVICE`. Per testare questo backend serve una variante personalizzata temporanea con `WS_SERVER_SERVICE=ON` (e `WEBUI_SERVER=ON` per aggirare una lacuna di compilazione non correlata in `esp3d_http_service.cpp`).

#### Backend 5 — USB CDC (a14)

**File:** `main/modules/log/usb_cdc/esp3d_log_usb_cdc_backend.cpp`
**Stato:** implementato. Richiede `USB_CDC_DEVICE_SERVICE=ON` (imposto da `cmake/sanity_check.cmake`). Costante `ESP3D_LOG_BACKEND_USB_CDC` = 5.
**Dipendenza:** driver `usb_cdc_device` (CDC #1 = log, CDC #0 = comandi)

Stesso design del backend SD: buffer di stream statico da 4 KB e un task di scrittura a priorità bassa che scrive su CDC #1 solo mentre un terminale tiene la porta aperta (DTR). Non installa mai TinyUSB (lo fa il client comandi USB CDC). Dettagli: [logging_backends.md](logging_backends.md#backend-5--usb-cdc-1-a14).

---

## Hook di runtime

Dal 2026-07, `esp3d_log_output()` invia ogni chiamata di log agli hook registrati **in aggiunta** alla normale scrittura sul backend. `esp3d_log` resta completamente indipendente da ciò che un hook fa con il messaggio.

```c
// esp3d_log.h
typedef void (*esp3d_log_hook_t)(int level, const char *message);

#define ESP3D_LOG_HOOKS_MAX 2   // fixed-size slots — no dynamic allocation

bool esp3d_log_register_hook(esp3d_log_hook_t hook);   // false if full or NULL
void esp3d_log_unregister_hook(esp3d_log_hook_t hook); // no-op if not found
```

- **`level`** — uno tra `ESP3D_LOG_LEVEL_ERROR / WARNING / DEBUG / ALL`.
- **`message`** — messaggio formattato semplice (senza decorazioni file/riga/timestamp), valido solo per la durata della chiamata. Copialo se serve.
- **Il filtro per livello è responsabilità dell'hook** — `esp3d_log` passa ogni chiamata senzadistinzioni.
- Quando `ESP3D_LOG == 0` (produzione), `register_hook` e `unregister_hook` vengono compilati come stub no-op: non serve una guardia `#if ESP3D_LOG` attorno alle chiamate di registrazione.
- Una terza chiamata a `register_hook()` (oltre `ESP3D_LOG_HOOKS_MAX = 2`) restituisce `false`.
- **L'invio avviene dopo il rilascio del mutex del log (a14).** Il messaggio viene copiato in un buffer locale (`msg_buf` è un buffer statico condiviso che un'altra attività potrebbe sovrascrivere), il mutex viene rilasciato e poi vengono eseguiti gli hook. L'invio sotto il mutex (che non è ricorsivo) causava un blocco di 200 ms e la perdita di una riga a ogni log con hook quando un hook scriveva a sua volta un log.
- **Guardia di ricorsione (`s_hook_dispatch_active`, a14).** Finché un invio è in corso, gli invii nidificati vengono ignorati, quindi un hook che scrive di nuovo un log non può creare ricorsione; la riga nidificata viene comunque scritta nel backend.

```mermaid
sequenceDiagram
    participant Caller
    participant Core as esp3d_log_output()
    participant Backend as Backend attivo
    participant Hook as onLogHook
    participant Hist as esp3d_system_message_history

    Caller->>Core: esp3d_log_e("message")
    Core->>Core: formattazione + suddivisione in più righe
    Core->>Backend: write(formatted_line)
    Core->>Core: copia del messaggio, rilascio del mutex del log
    Core->>Hook: hook(ESP3D_LOG_LEVEL_ERROR, "message") (ignorato se un invio è già in corso)
    Hook->>Hook: level == ERROR?
    Hook->>Hist: esp3d_system_message_add(error, "message")
    Hist->>Hist: push nella deque (limite 20 voci)
    Hist->>Values: esp3dXValues.set_value(local_message_history, ...)
```

### Consumer di riferimento: `esp3d_system_message_history`

`main/core/esp3d_system_message_history.cpp` registra un hook che cattura i messaggi di livello di errore in una piccola cronologia volatile (solo RAM, max 20 voci, azzerata al riavvio) visualizzata nell'elenco di messaggi **Local** della schermata di stato del firmware:

```c
// main/core/esp3d_system_message_history.cpp
static void onLogHook(int level, const char *message) {
    if (level == ESP3D_LOG_LEVEL_ERROR) {
        esp3d_system_message_add(ESP3DSystemMessageType::error, message);
    }
}

void esp3d_system_message_hook_log_errors() {
    esp3d_log_register_hook(onLogHook);
}
```

Registrato una volta da `UIManager::initialize()` in `main/display/esp3d_ui.cpp` — solo quando esiste una schermata che possa visualizzare gli errori. Ogni chiamata esistente a `esp3d_log_e(...)` nel firmware viene quindi automaticamente mostrata su quella schermata, senza bisogno di modifiche nei singoli punti di chiamata.

### Quando usare un hook rispetto a una chiamata diretta

| Situazione | Approccio consigliato |
|---|---|
| Si vuole che un `esp3d_log_e(...)` esistente alimenti anche un consumer | **Registra un hook** — nessuna modifica necessaria nel punto di chiamata |
| L'evento non è naturalmente un errore (ad es. un avviso dell'interfaccia) | **Chiama direttamente il consumer** — `esp3d_system_message_add(warning, ...)` bypassa completamente l'hook |

---

## Sequenza di inizializzazione

`esp3d_log_init()` viene chiamata una volta da `ESP3DX::begin()` in `main/main.cpp`:

```mermaid
flowchart LR
    A["esp3d_log_init()"]
    B["Crea mutex FreeRTOS\ns_log_mutex"]
    C["Sopprimi i tag di log\nrumorosi di ESP-IDF (wifi, sdmmc, …)\na meno che SHOW_ESP_LOG"]
    D["esp3d_log_get_backend()\n→ descrittore del backend attivo"]
    E["backend->init()"]

    A --> B --> C --> D --> E
```

---

## Flusso dei dati

```mermaid
flowchart TD
    A["esp3d_log_e('Failed: %d', err)"]
    B{{"Verifica livello:\nESP3D_LOG >= 1?"}}
    C["esp3d_log_output(\n  ESP3D_LOG_LEVEL_ERROR, LOG_COLOR_ERROR,\n  __FILE__, __LINE__, __FUNCTION__,\n  'Failed: %d', err\n)"]
    D["Acquisire il mutex (200 ms o scartare)"]
    E["vsnprintf → msg_buf\nad es. 'Failed: 5'"]
    F{{"s_hooks[i] != NULL?\n(fino a 2)"}}
    G["hook(ERROR, 'Failed: 5')"]
    H["Costruire la stringa di intestazione:\n'[esp3d_serial_client.cpp:127] begin(): '"]
    I["Costruire il rientro di continuazione\n(stessa larghezza dell'intestazione)"]
    J["Dividere su \n / \r"]
    K["write_line(color, header|indent, segment)"]
    L["Comporre la riga:\nprefix + timestamp + color\n+ header + text + reset + \\n"]
    M["backend->write(line_buf, len)"]
    N["backend->flush()"]
    O["Rilasciare il mutex"]

    A --> B
    B -->|"Sì"| C
    B -->|"No"| Z["(nulla - costo zero)"]
    P["Copia msg_buf in un buffer locale"]
    C --> D --> E --> H --> I --> J --> K --> L --> M --> N --> P --> O --> F
    F -->|"Sì, nessun dispatch in esecuzione"| G --> F
    F -->|"Fatto"| END["return"]
```

Gli hook vengono eseguiti per ultimi, dopo il rilascio del mutex (a14).

---

## Punti di integrazione

| Modulo | Relazione |
|---|---|
| `main/main.cpp` → `ESP3DX::begin()` | Chiama `esp3d_log_init()` all'avvio |
| `main/display/esp3d_ui.cpp` → `UIManager::initialize()` | Chiama `esp3d_system_message_hook_log_errors()` per registrare la hook degli errori dell'interfaccia |
| `main/core/esp3d_system_message_history.cpp` | Implementa `onLogHook`; inoltra gli errori a `esp3dXValues` (`local_message_history`) e alla schermata di stato del firmware |
| `main/modules/socket_server/` | Il backend Telnet (3) dipende da `esp3dSocketServer` |
| `main/modules/websocket_server/` | Il backend WebSocket (4) dipende da `esp3dWsServerDataService` |
| `main/modules/filesystem/esp3d_sd.h` | Il backend SD (1) dipende dall'accessore SD condiviso — vedi [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
| `cmake/dev_tools.cmake` | Imposta `ESP3D_LOG`, `ESP3D_LOG_BACKEND`, `ESP3D_LOG_TIMESTAMP`, `DISABLE_COLOR_LOG`, `ESP3D_LOG_BUFFER_SIZE` |
| `cmake/sanity_check.cmake` | Genera errori fatali se i backend SD/Telnet/WebSocket vengono selezionati senza i servizi richiesti |

---

## Esempi di utilizzo

**Traccia di routine — conservata a lungo termine, inattiva a meno che `ESP3D_LOG=4`:**
```c
esp3d_log("Connection state: %d -> %d", old_state, new_state);
```

**Sessione di debug mirata** — promuovi temporaneamente a `_d` e torna indietro al termine:
```c
esp3d_log_d("Parsed value=%d from '%s'", value, raw);
```

**Condizione recuperabile / degradata:**
```c
esp3d_log_w("MTU negotiation failed (status %d), using default: %d", status, mtu);
```

**Errore che l'utente potrebbe dover conoscere** — emerge anche nella schermata di stato del firmware tramite la hook:
```c
esp3d_log_e("Failed to connect to %s:%d", host, port);
```

**Formattazione di `uint64_t` (`%llu` non supportata dalla printf di nanolib):**
```c
esp3d_log("Free heap: %s bytes", U64_STR(esp_get_free_heap_size()));
```

**Messaggio su più righe — diviso automaticamente e rientrato per l'allineamento:**
```c
esp3d_log("Connecting:\n  host=%s\n  port=%d\n  timeout=%dms", host, port, timeout_ms);
```
