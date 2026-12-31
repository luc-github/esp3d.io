---
title: "logging_backends — Implementazioni dei backend di output dei log"
---

# logging_backends — Implementazioni dei backend di output dei log

Questo modulo contiene i cinque backend di output dei log dipendenti dall'applicazione per il sottosistema `esp3d_log`: scheda SD, UART secondaria, Telnet, WebSocket e USB CDC (novità di a14). Per la panoramica completa del sistema (macro, gating dei livelli, formato, hook, configurazione della build), consulta [esp3d_log.md](esp3d_log.md).

---

## Contesto

Il componente `esp3d_log` (`components/esp3d_log/`) è mantenuto senza dipendenze, così può essere incluso in qualsiasi build. I backend che dipendono da servizi di livello applicazione (filesystem, rete, driver UART) non possono risiedere all'interno di quel componente. Risiedono qui — una sottodirectory per backend sotto `main/modules/log/` — e vengono compilati condizionalmente da `main/CMakeLists.txt` quando viene selezionato il corrispondente valore `ESP3D_LOG_BACKEND`.

```
main/modules/log/
├── sd/
│   └── esp3d_log_sd_backend.cpp        # Backend 1: SD card
├── uart2/
│   └── esp3d_log_uart2_backend.cpp     # Backend 2: secondary UART
├── telnet/
│   └── esp3d_log_telnet_backend.cpp    # Backend 3: reuses esp3dSocketServer
├── websocket/
│   └── esp3d_log_websocket_backend.cpp # Backend 4: reuses esp3dWsServerDataService
└── usb_cdc/
    └── esp3d_log_usb_cdc_backend.cpp   # Backend 5: native USB CDC #1
```

Il backend seriale senza dipendenze (valore 0) risiede all'interno del componente in `components/esp3d_log/backends/esp3d_log_serial.c` ed è sempre disponibile.

---

## Interfaccia condivisa

Ogni backend implementa la stessa struct a quattro funzioni definita in `components/esp3d_log/esp3d_log_backend.h`:

```c
typedef struct {
    void (*init)(void);                       // called once from esp3d_log_init()
    void (*write)(const char *data, int len); // called per formatted line
    void (*flush)(void);                      // called after each write()
    void (*deinit)(void);                     // release resources
} esp3d_log_backend_t;

// Each backend source file provides exactly one of these:
const esp3d_log_backend_t *esp3d_log_get_backend(void);
```

Il dispatcher principale (`esp3d_log_output()` in `esp3d_log.c`) chiama `backend->write()` per ogni riga formattata, poi `backend->flush()` immediatamente dopo. Il puntatore `data` passato a `write()` è un buffer statico valido solo per la durata di quella chiamata — i backend devono consumarlo in modo sincrono o copiarlo.

### Guard di compilazione

Tutti e cinque i backend sono soggetti alla stessa condizione usata dal core:

```cpp
#if ESP3D_LOG || ESP3D_X_BENCHMARK
// ... implementation ...
#endif
```

I backend partecipano quindi alle build di benchmark (`ESP3D_X_BENCHMARK`) anche quando la registrazione generale dei log è disabilitata.

---

## Principi di progettazione condivisi

Tutti e cinque i backend seguono gli stessi vincoli:

| Principio | Motivazione |
|---|---|
| **Non bloccare mai il task che chiama** | `write()` può essere chiamato dal task LVGL sul Core 1. Qualsiasi blocco lì ritarda il rendering dell'interfaccia. |
| **Best effort / scarto se occupato** | Riprovare o attendere in `write()` trasformerebbe una chiamata di log in un evento di flow control che può fermare i task in tempo reale. I backend SD e USB CDC mettono in buffer le righe in un buffer di stream statico in RAM, svuotato dal loro task a priorità bassa, e scartano (e contano) le righe quando è pieno. |
| **Nessuna allocazione nell'heap** | Solo initializer statici, buffer e task statici, stato locale sullo stack; nessun `malloc()` dentro `write()`. |
| **Guardia di rientranza dove necessario** | Alcuni backend passano da servizi che internamente chiamano `esp3d_log_*`, creando un percorso di rientro attraverso `esp3d_log_output()`. Un `volatile bool s_in_write` impedisce la ricorsione infinita. |
| **`flush()` no-op tranne seriale** | SD e USB CDC sono asincroni (il loro task di scrittura esegue il flush). UART2 e WebSocket dovrebbero bloccarsi in attesa dello svuotamento hardware. Solo il backend seriale esegue il flush (`fflush(stdout)`). |

---

## Backend 1 — Scheda SD

**File:** `main/modules/log/sd/esp3d_log_sd_backend.cpp`
**Richiede:** `SD_CARD_SERVICE=ON` (imposto da `cmake/sanity_check.cmake`)
**Dipendenza:** `ESP3DSd` tramite `filesystem/esp3d_sd.h`, buffer di stream statico e task FreeRTOS

Riscritto in a14 attorno a una regola di [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md): un client di log è un osservatore, non deve mai disturbare il sistema osservato.

```mermaid
sequenceDiagram
    participant Task as Task di logging
    participant W as sd_log_write()
    participant BUF as buffer di stream (4 KB, statico)
    participant WT as task sd_log (core 0, idle+1)
    participant SD as ESP3DSd

    Task->>W: write(line, len) sotto il mutex di esp3d_log_output()
    alt spazio insufficiente per la riga intera
        W->>W: s_dropped++ (riga scartata)
    else
        W->>BUF: xStreamBufferSend(line, 0 timeout)
    end
    loop ogni 200 ms (o quando arrivano i dati)
        WT->>BUF: riceve fino a 512 B
        alt SD non montata o accessFS() occupato
            WT->>WT: mantiene il chunk, riprova più tardi
        else SD disponibile
            WT->>SD: open("/esp3dlog.txt", "a")
            WT->>SD: marcatore di boot (primo flush) o "log continuato" (dopo una rotazione)
            WT->>SD: scrive il chunk + fino ad altri 8 chunk
            WT->>SD: "[log] N righe scartate" se ce ne sono, a fine riga
            WT->>SD: close, ruota se > 1 MB, releaseFS()
        end
    end
```

### Behaviour

- **`write()` non blocca mai e non tocca mai la SD.** Copia l'intera riga in un buffer di stream statico di 4 KB in RAM (`SD_LOG_BUF_SIZE`), oppure la scarta e la conta quando il buffer è pieno (riga intera o niente: una riga parziale corromperebbe il file). A perdere è l'osservatore, mai il sistema.
- **Un task dedicato di scrittura svuota il buffer** (`sd_log`, stack statico di 4 KB, priorità `tskIDLE_PRIORITY + 1`, vincolato al core 0, fuori dal core LVGL). Si sveglia ogni 200 ms (`SD_LOG_FLUSH_MS`) e scrive in chunk di 512 byte: una open / append / close per flush, non per riga, con un limite di 8 chunk aggiuntivi (`SD_LOG_MAX_CHUNKS_PER_FLUSH`) per mantenere breve l'occupazione della SD per gli altri utenti SD. I task che scrivono nel log (RX seriale, host gcode, LVGL) non attendono mai l'I/O della SD.
- **Le righe di boot vengono conservate.** Le righe registrate prima del montaggio della SD restano nel buffer (fino alla sua dimensione) e vengono scritte appena la SD è disponibile.
- **Marcatore di boot.** Il file accumula i boot (modalità append): il primo flush scrive `===== boot (reset reason: <reason>) =====` (`esp3d_hal::resetReason()`). Dopo una rotazione, il nuovo file inizia con `===== log continued (boot reset reason: <reason>) =====`.
- **Le righe scartate vengono segnalate** come `[log] N line(s) dropped (log buffer full)`, solo quando i dati scritti finora terminano una riga, così l'avviso non finisce mai a metà riga.
- **Rotazione invece di troncamento.** Oltre `SD_LOG_MAX_SIZE` (1 MB), `/esp3dlog.txt` viene rinominato `/esp3dlog.old.txt` (il file vecchio precedente viene sostituito) e inizia un nuovo file.
- **SD condivisa.** Lo scrittore prende la SD solo per i pochi ms di un flush e ritenta semplicemente più tardi quando `accessFS()` la segnala occupata (job in esecuzione, MCU con SD condivisa).
- **`flush()` è un no-op** (asincrono per progetto). `init()` crea il buffer di stream e il task, tutto allocato staticamente (backend solo per debug). Se il buffer non può essere creato, ogni `write()` viene scartato.
- **Scrittore singolo / lettore singolo**, come richiedono i buffer di stream di FreeRTOS: `write()` viene sempre chiamato sotto il mutex `esp3d_log_output()` e il task scrittore è l'unico lettore.

### Consequence

Durante un job attivo o mentre la SD è assegnata altrove, le righe attendono nel buffer invece di essere perse, purché entrino in 4 KB. Vedi [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) per il modello di arbitraggio della SD.

---

## Backend 2 — UART secondaria

**File:** `main/modules/log/uart2/esp3d_log_uart2_backend.cpp` **Richiede:** la scheda `board_config.h` deve definire tre macro (vedi sotto). **Nessuna scheda in questo repo le definisce attualmente.** **Dipendenza:** ESP-IDF `driver/uart.h`, `driver/gpio.h`

### Definizioni di scheda richieste

```c
// Must be a UART port genuinely separate from UART_PORT_IDX (the CNC serial link).
#define ESP3D_LOG_UART_PORT_IDX   UART_NUM_1    // e.g. UART_NUM_1 or UART_NUM_2
#define ESP3D_LOG_UART_TX_PIN     GPIO_NUM_xx
#define ESP3D_LOG_UART_RX_PIN     GPIO_NUM_xx
// Optional — defaults to 115200 if omitted:
#define ESP3D_LOG_UART_BAUD_RATE_BPS  115200
```

Se uno dei primi tre è assente, viene generato un `#error` in fase di compilazione con un messaggio esplicativo. Non esiste un fallback silenzioso. Riutilizzare silenziosamente i pin della UART principale corromperebbe la comunicazione CNC.

### Comportamento

- **`init()`** installa il driver UART con:
  - Buffer anulare TX: 512 byte (svuotato dall'ISR — `write()` copia i dati e ritorna immediatamente)
  - Buffer anulare RX: 256 byte (richiesto dall'API del driver ESP-IDF; non letto — si tratta di un canale di log a senso unico)
  - Se una qualsiasi chiamata di init di ESP-IDF fallisce, `s_initialized` resta `false` e tutte le chiamate `write()` successive sono no-op.
- **`write()`** chiama `uart_write_bytes()`. Sicuro da qualsiasi task, incluso LVGL.
- **`flush()`** è un no-op — bloccarsi su `uart_wait_tx_done()` fermerebbe il task che chiama.
- **`deinit()`** chiama `uart_driver_delete()` per liberare la porta.

### Test

Poiché nessuna scheda definisce oggi i pin richiesti, per verificare che il backend compili è necessario aggiungere temporaneamente le tre definizioni al `board_config.h` di una scheda con valori `GPIO_NUM_*` arbitrari, compilare e poi ripristinare.

---

## Backend 3 — Telnet

**File:** `main/modules/log/telnet/esp3d_log_telnet_backend.cpp`  
**Richiede:** `SOCKET_SERVER_SERVICE=ON` (imposto da `cmake/sanity_check.cmake`)  
**Dipendenza:** `ESP3DSocketServer` tramite `socket_server/esp3d_socket_server.h`, `ESP3DClient` tramite `esp3d_client.h`

```mermaid
sequenceDiagram
    participant Task
    participant Backend as telnet_log_write()
    participant Server as esp3dSocketServer

    Task->>Backend: write(line, len)
    alt s_in_write == true
        Backend-->>Task: (guardia di rientranza - scarta)
    else
        Backend->>Server: isConnected()?
        alt nessun client collegato
            Server-->>Backend: false
            Backend-->>Task: (scarto silenzioso)
        else client connesso
            Server-->>Backend: true
            Backend->>Backend: s_in_write = true
            Backend->>Backend: ESP3DClient::newMsg(system, socket_server, data, len)
            Backend->>Server: process(msg)
            note over Server: solo accodamento (protetto da mutex),<br>invio effettivo sul task del socket server
            Backend->>Backend: s_in_write = false
        end
    end
```

### Comportamento

- **Riusa `esp3dSocketServer`** invece di aprire un secondo server TCP. Una riga di log diventa un singolo `ESP3DMessage` instradato tramite `ESP3DClientType::socket_server`, lo stesso percorso seguito da qualsiasi altro testo diretto a un socket.
- **`process()` accoda soltanto.** La scrittura effettiva sul socket avviene più tardi sul task del socket server (il suo percorso di invio diretto è riservato alle risposte ai comandi, mai a queste righe di origine di sistema). `write()` è quindi sicuro da chiamare da qualsiasi task, incluso LVGL.
- **Id di broadcast (fix in a14).** `ESP3DClient::newMsg()` imposta `request_id` con un timestamp e il socket server invia solo i messaggi il cui id è 0 o corrisponde al socket di un client, quindi le righe di log venivano scartate. Ora il backend imposta `msg->request_id.id = 0` (broadcast a ogni client collegato).
- **Nessuna dipendenza dal boot iniziale.** La guardia `isConnected()` restituisce false finché un client telnet non si connette effettivamente. Il backend non fa nulla prima di allora.
- **Guardia di rientranza (`s_in_write`).** `ESP3DSocketServer::process()` chiama `esp3d_log_e()` quando la sua coda di invio è piena. Senza la guardia, quel log di errore rientrerebbe in `telnet_log_write()` attraverso `esp3d_log_output()`, con ricorsione infinita su una coda persistentemente piena.

### Vincolo di build

`SOCKET_SERVER_SERVICE` e `SOCKET_CLIENT_SERVICE` (TCP CNC-over-WiFi) sono mutuamente esclusivi. Il backend Telnet non può essere usato con le varianti CNC-over-WiFi. Consulta [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) per la tabella di compatibilità.

## Backend 4 — WebSocket

**File:** `main/modules/log/websocket/esp3d_log_websocket_backend.cpp`  
**Richiede:** `WIFI_SERVICE=ON`, `WEB_SERVICES=ON` e `WS_SERVER_SERVICE=ON` insieme (imposto da `cmake/sanity_check.cmake`)  
**Dipendenza:** `ESP3DWsDataService` tramite `websocket_server/esp3d_ws_data_service.h`, `ESP3DClient` tramite `esp3d_client.h`

### Comportamento

- **Riutilizza `esp3dWsServerDataService`** nello stesso modo in cui il backend Telnet riutilizza `esp3dSocketServer`. Una riga di log diventa un `ESP3DMessage` instradato tramite `ESP3DClientType::websocket_server`.
- **Percorso di chiamata: `process()` → `BroadcastTxt()` → `pushMsgTxt()` → `httpd_ws_send_frame_async()`.** La chiamata finale è l'API `httpd` di ESP-IDF progettata per essere invocata in modo sicuro da qualsiasi task: mette il frame in coda sul worker del server httpd stesso. `write()` è sicura da qualsiasi task, incluso LVGL.
- **Nessuna dipendenza dall'avvio iniziale.** La guardia `isConnected()` restituisce false finché non si collega un client WS.
- **Id di broadcast (correzione a14).** Come per Telnet, `msg->request_id.id = 0`: un id diverso da zero faceva sì che `process()` inviasse a quel socket (inesistente). Con l'autenticazione, i dati di broadcast vanno solo ai socket `/wsdata` autorizzati (vedi [websocket_server.md](websocket_server.md)); `process()` non chiama mai il servizio di autenticazione, quindi il task di logging non può andare in deadlock su di esso.
- **Guardia di reentrabilità (`s_in_write`), più rigorosa di quella di Telnet.** `process()` chiama `esp3d_log()` incondizionatamente a *ogni* singola invocazione (non solo in caso di errore). Senza la guardia, la primissima chiamata al backend rientrerebbe immediatamente in `ws_log_write()` attraverso `esp3d_log_output()` e ricadrebbe in sé senza fine.

### Vincoli di build

Nessuna variante PiBot distribuisce `WS_SERVER_SERVICE=ON` come predefinito: tutte le varianti WiFi usano `SOCKET_CLIENT_SERVICE`, che è mutuamente esclusivo con `WS_SERVER_SERVICE`. Per testare questo backend serve una variante personalizzata temporanea. Quando la si costruisce, abilita anche `WEBUI_SERVER=ON` per evitare una lacuna di compilazione non correlata in `esp3d_http_service.cpp` che si verifica con `WS_SERVER_SERVICE=ON` + `WEBUI_SERVER=OFF`.

---

## Backend 5 — USB CDC #1 (a14)

**File:** `main/modules/log/usb_cdc/esp3d_log_usb_cdc_backend.cpp`
**Richiede:** `USB_CDC_DEVICE_SERVICE=ON` (imposto da `cmake/sanity_check.cmake`; scheda ESP32-S2 / S3 con USB nativa)
**Dipendenza:** driver `usb_cdc_device` (`usb_cdc_device_connected()`, `USB_CDC_DEVICE_PORT_LOG`), buffer di stream statico e task FreeRTOS

Il dispositivo USB nativo espone due porte CDC: CDC #0 trasporta i comandi (il client di comando USB CDC), CDC #1 trasporta i log. Le loro sessioni sono indipendenti. Stesso schema del backend SD:

- **`write()` non si blocca mai e non tocca mai USB.** Copia la riga in un buffer di stream statico di 4 KB, oppure la scarta e la conta quando il buffer è pieno.
- **Un task di scrittura a bassa priorità** (`usb_log`, stack statico di 3 KB, `tskIDLE_PRIORITY + 1`, core 0) svuota il buffer verso CDC #1 in blocchi da 256 byte, svegliandosi ogni 50 ms, **solo mentre un terminale tiene aperta quella porta (DTR)**. Un host che non legge viene attenduto al massimo 100 ms per scrittura.
- **Le righe di boot vengono conservate.** Le righe registrate prima dell'apertura della porta (boot, TinyUSB non ancora installato) restano nel buffer fino alla sua dimensione; le righe più recenti vengono scartate e contate finché un terminale non le legge. Quando un terminale apre la porta riceve un marcatore `===== log (reset reason: <reason>) =====`; le righe scartate vengono segnalate come `[log] N line(s) dropped (log buffer full)`.
- **Questo backend non installa mai TinyUSB.** Il driver globale viene installato dal client di comando USB CDC, ed è per questo che `USB_CDC_DEVICE_SERVICE` è richiesto. L'output della ROM / del bootloader e i messaggi di panic non sono raggiungibili.
- **Nessuna ricorsione:** né `write()` né il percorso di scrittura USB chiamano `esp3d_log`, quindi non c'è alcuna guardia di reentrabilità.

Vedi [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md), "Native USB Device".

---

## Confronto tra le guardie di reentrabilità

| Backend | Ha una guardia | Causa della re-entrance |
|---|---|---|
| Seriale (0) | No | `esp_log_write()` non richiama `esp3d_log` |
| Scheda SD (1) | No | Le operazioni sul filesystem SD non richiamano `esp3d_log` |
| UART secondaria (2) | No | `uart_write_bytes()` non richiama `esp3d_log` |
| Telnet (3) | Sì (`s_in_write`) | `esp3dSocketServer::process()` chiama `esp3d_log_e()` quando la coda è piena |
| WebSocket (4) | Sì (`s_in_write`) | `esp3dWsServerDataService::process()` chiama `esp3d_log()` a ogni invocazione |
| USB CDC (5) | No | Né `write()` né il percorso di scrittura USB chiamano `esp3d_log` |

---

## Il flag del linker `-u esp3d_log_get_backend`

`components/esp3d_log/CMakeLists.txt` aggiunge:

```cmake
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u esp3d_log_get_backend")
```

ogni volta che `ESP3D_LOG_BACKEND != 0`. **Non rimuoverlo.** Senza di esso, i backend 1-5 non si collegano e restituiscono un errore "undefined reference" anche se il `.cpp` del backend viene compilato correttamente. Causa principale: ESP-IDF analizza `libmain.a` (dove risiedono questi backend) prima della libreria di questo componente, quindi al momento in cui viene vista la referenza in `esp3d_log.c.obj` il linker ha già superato `libmain.a` e non la rianalizza. Il flag `-u` forza il trattamento del simbolo come "richiesto" fin dall'inizio del link, estraendo l'oggetto del backend da `libmain.a` indipendentemente dall'ordine di scansione: la stessa idiomatica usata dai componenti di ESP-IDF.

> **Usa sempre una directory di build nuova quando cambi `ESP3D_LOG_BACKEND`.** Una build incrementale potrebbe mantenere silenziosamente il backend compilato in precedenza e segnalare il successo senza alcun errore.

---

## Aggiunta di un nuovo backend

1. **Crea una sottodirectory** sotto `main/modules/log/` (ad es. `main/modules/log/mybackend/`).

2. **Implementa le quattro funzioni** e la factory, seguendo lo schema di un backend esistente:

```cpp
#include "esp3d_log_backend.h"

#if ESP3D_LOG || ESP3D_X_BENCHMARK

namespace {

void mybackend_init(void)   { /* open resources — or no-op */ }
void mybackend_flush(void)  { /* flush if buffered — or no-op */ }
void mybackend_deinit(void) { /* close/release — or no-op */ }

void mybackend_write(const char *data, int len) {
    if (!data || len <= 0) { return; }
    // Must never block. Drop on any busy condition.
    // Add a reentrancy guard (volatile bool s_in_write) if the
    // destination service internally calls any esp3d_log_* macro.
}

const esp3d_log_backend_t my_backend = {
    .init   = mybackend_init,
    .write  = mybackend_write,
    .flush  = mybackend_flush,
    .deinit = mybackend_deinit,
};

}  // namespace

extern "C" const esp3d_log_backend_t *esp3d_log_get_backend(void) {
    return &my_backend;
}

#endif
```

3. **Assegna un valore numerico** (ad es. `6`) e aggiungi un controllo dei prerequisiti in `cmake/sanity_check.cmake` per eventuali flag di servizio CMake richiesti.

4. **Registralo in `main/CMakeLists.txt`** nel blocco condizionale `ESP3D_LOG_BACKEND`, così che venga aggiunta esattamente una sottodirectory di backend alla build.

5. **Documentalo** in `cmake/dev_tools.cmake` (il commento che elenca i backend) e in [esp3d_log.md](esp3d_log.md) (la tabella dei backend nella §4).

---

## Punti di integrazione

| Modulo | Relazione |
|---|---|
| [esp3d_log.md](esp3d_log.md) | Sistema principale: macro, pipeline di formattazione, mutex e meccanismo di hook che chiamano questi backend |
| `components/esp3d_log/esp3d_log_backend.h` | Definisce `esp3d_log_backend_t`, l'interfaccia che tutti i backend implementano |
| `components/esp3d_log/esp3d_log.c` | Chiama `esp3d_log_get_backend()` all'inizializzazione; chiama `write()` e `flush()` a ogni evento di log |
| `main/modules/filesystem/esp3d_sd.h` | Il backend SD (1) usa `ESP3DSd::accessFS()` / `releaseFS()` — vedi [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
| [socket_server.md](socket_server.md) | Il backend Telnet (3) dipende da `esp3dSocketServer` |
| [websocket_server.md](websocket_server.md) | Il backend WebSocket (4) dipende da `esp3dWsServerDataService` |
| `cmake/dev_tools.cmake` | Imposta `ESP3D_LOG_BACKEND` (predefinito: `0`); il commento elenca tutti i valori validi |
| `cmake/sanity_check.cmake` | Impone i prerequisiti di servizio per i backend 1, 3, 4 e 5 |
| Driver `usb_cdc_device` | Il backend USB CDC (5) scrive su CDC #1; vedi [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) |
| `main/CMakeLists.txt` | Aggiunge esattamente una sottodirectory di backend in base a `ESP3D_LOG_BACKEND` |
