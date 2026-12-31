---
title: "Modulo comandi ESP3D"
---

# Modulo comandi ESP3D

## Introduzione

Il modulo `esp3d_commands` è il motore centrale di smistamento dei comandi del firmware ESP3D. Implementa la classe `ESP3DCommands`, che rileva, analizza, autentica, instrada e risponde a tutti i comandi di controllo `[ESPxxx]` ricevuti da qualsiasi canale di trasporto.

Ogni percorso di comunicazione — UART seriale, Bluetooth SPP/BLE, seriale USB, socket TCP, WebSocket — fa confluire in questo modulo il testo in ingresso. Quando all'interno di un messaggio viene rilevato un token di comando `[ESPxxx]`, il modulo ne prende il controllo: estrae i parametri, applica il livello di autenticazione del chiamante, esegue il metodo handler corrispondente e invia poi la risposta al client di origine in formato testo semplice o JSON.

Il modulo è responsabile anche dell'inoltro dei messaggi non di comando al firmware CNC tramite il trasporto attivo e della gestione dello streaming delle risposte in più parti (tipi di messaggio head / core / tail).

---

## Panoramica dell'architettura

```
                    ┌─────────────────────────────────┐
                    │     Communication Transports     │
                    │  Serial │ BT │ USB │ Socket │ WS │
                    └──────────────┬──────────────────┘
                                   │ ESP3DMessage
                                   ▼
                    ┌──────────────────────────────────┐
                    │         ESP3DCommands            │
                    │  process() → is_esp_command()    │
                    │  → execute_internal_command()    │
                    └───┬──────────────────────────────┘
                        │
            ┌───────────┼──────────────────────────────┐
            ▼           ▼                              ▼
  ESP3DAuthentication  ESP3DSettings            ESP3DValues
  (auth gate)          (NVS read/write)         (runtime events)
            │
            ▼
    ┌──────────────────────────────────────────────────┐
    │               Command Handlers                   │
    │  System │ Network │ Files │ Display │ Auth │ …   │
    └──────────────────────────────────────────────────┘
            │
            ▼  dispatch() / dispatchAnswer()
                    ┌───────────────────┐
                    │  Target Transport │
                    └───────────────────┘
```

---

## Posizione del modulo

| Voce | Percorso |
|---|---|
| Dichiarazione della classe | `main/core/includes/esp3d_commands.h` |
| Implementazioni dei comandi | `main/core/commands/esp*.cpp` |
| Gruppo nell'albero dei moduli | `Core_Platform_&_Infrastructure` → `esp3d_commands` |

---

## Tipi di dati principali

### `ESP3DMessage`

Il contenitore di messaggi universale che scorre in ogni trasporto e in questo modulo.

```cpp
struct ESP3DMessage {
    uint8_t              *data;                    // Raw payload bytes
    size_t                size;                    // Payload size
    ESP3DClientType       origin;                  // Sending client type
    ESP3DClientType       target;                  // Receiving client type
    ESP3DAuthenticationLevel authentication_level; // guest / user / admin
    ESP3DRequest          request_id;              // Response routing key
    ESP3DMessageType      type;                    // head | core | tail
    ESP3DMessagePriority  priority;                // normal (back) | high (front)
};
```

`ESP3DMessageType` gestisce lo streaming in più parti: una singola risposta logica viene suddivisa in un `head` (segmento iniziale), zero o più segmenti `core` (voci del corpo) e un `tail` (segmento finale con il riepilogo). Questo evita allocazioni di heap di grandi dimensioni per gli elenchi di directory o per il dump delle impostazioni.

### `ESP3DCommands` (riassunto dell'API pubblica)

```cpp
class ESP3DCommands {
public:
    // Command detection and dispatch
    bool is_esp_command(uint8_t *sbuf, size_t len);
    void process(ESP3DMessage *msg);
    void execute_internal_command(int cmd, int cmd_params_pos, ESP3DMessage *msg);

    // Structured response helpers
    bool dispatchAnswer(ESP3DMessage *msg, uint cmdid, bool json,
                        bool hasError, const char *answerMsg);
    bool dispatchIdValue(bool json, const char *Id, const char *value,
                         ESP3DClientType target, ESP3DRequest requestId,
                         bool isFirst = false);
    bool dispatchKeyValue(bool json, const char *key, const char *value,
                          ESP3DClientType target, ESP3DRequest requestId,
                          bool nested = false, bool isFirst = false);
    bool dispatchSetting(bool json, const char *filter,
                         ESP3DSettingIndex index, const char *help,
                         const char **optionValues, const char **optionLabels,
                         uint32_t maxsize, uint32_t minsize, uint32_t minsize2,
                         uint8_t precision, const char *unit, bool needRestart,
                         ESP3DClientType target, ESP3DRequest requestId,
                         bool isFirst = false);
    bool dispatchAuthenticationError(ESP3DMessage *msg, uint cmdid, bool json);

    // Command channels without a session record (UART0 console, USB CDC
    // device): pwd= handling and guest refusal per line (AUTHENTICATION builds)
    bool checkCommandChannelLine(ESP3DAuthenticationLevel &level,
                                 const uint8_t *msg, size_t size);

    // FACTORY builds: point the next boot to the factory partition
    bool rebootToFactory();

    // Low-level dispatch overloads
    bool dispatch(ESP3DMessage *msg);
    bool dispatch(ESP3DMessage *msg, const char *sbuf);
    bool dispatch(ESP3DMessage *msg, uint8_t *sbuf, size_t len);
    bool dispatch(const char *sbuf, ESP3DClientType target,
                  ESP3DRequest requestId,
                  ESP3DMessageType type = ESP3DMessageType::head,
                  ESP3DClientType origin = ESP3DClientType::command,
                  ESP3DAuthenticationLevel authentication_level =
                      ESP3DAuthenticationLevel::guest);

    // Parameter extraction
    const char *get_param(ESP3DMessage *msg, uint start,
                          const char *label, bool *found = nullptr);
    const char *get_clean_param(ESP3DMessage *msg, uint start);
    bool        hasTag(ESP3DMessage *msg, uint start, const char *label);
    bool        has_param(ESP3DMessage *msg, uint start);

    // Output client management
    ESP3DClientType getOutputClient(bool fromSettings = false);
    void            setOutputClient(ESP3DClientType output_client);
    bool            canSendData();
    void            flush();
};
```

---

## Flusso di elaborazione dei comandi

```
Transport RX task
      │
      │  ESP3DMessage (raw bytes from wire)
      ▼
ESP3DCommands::process(msg)
      │
      ├── is_esp_command() ─── No ──► forward to CNC transport (GCode path)
      │
      └── Yes: extract cmd number + params_pos
                │
                ▼
      execute_internal_command(cmd, params_pos, msg)
                │
                ├── [ESP3D_AUTHENTICATION_FEATURE]
                │   check msg->authentication_level
                │   insufficient? ──► dispatchAuthenticationError()
                │
                └── route to ESPxxx(cmd_params_pos, msg)
                            │
                            ├── get_param() / hasTag() / get_clean_param()
                            ├── business logic (FS, settings, network…)
                            │
                            ├── dispatch(msg, head_payload)       [type=head]
                            ├── dispatch(newMsg, entry_payload)   [type=core] ×N
                            └── dispatch(newMsg, tail_payload)    [type=tail]
                                        │
                                        ▼
                               Target client TX queue
```

---

## Formato della risposta

Ogni handler rispetta un tag `json` opzionale nei parametri del comando. Senza di esso l'output è un testo leggibile da un umano; con `json` è un JSON strutturato compatibile con la WebUI.

**Esempio di testo semplice (elenco della directory ESP720):**
```
Directory on Flash : /
[config]
boot.txt            2024-01-15 10:23:01   512 B
Files: 1, Dirs: 1
Total: 1.00 MB, Used: 24.00 KB, Available: 1.00 MB
```

**Esempio JSON (elenco della directory ESP720):**
```json
{
  "cmd": "720",
  "status": "ok",
  "data": {
    "path": "/",
    "files": [
      {"name": "config", "size": "-1"},
      {"name": "boot.txt", "size": "512 B", "time": "2024-01-15 10:23:01"}
    ],
    "total": "1.00 MB",
    "used": "24.00 KB",
    "occupation": "2"
  }
}
```

---

## Modello di autenticazione

Tutti i comandi verificano `msg->authentication_level` prima dell'esecuzione. Il modello ha tre livelli:

| Livello | Simbolo | Accesso |
|---|---|---|
| Nessuna autenticazione | `guest` | Solo comandi pubblici in sola lettura |
| Utente normale | `user` | La maggior parte dei comandi in lettura + scritture limitate |
| Amministratore | `admin` | Tutti i comandi, inclusa la scrittura delle impostazioni |

Quando l'accesso viene negato, `dispatchAuthenticationError()` invia un errore strutturato senza rivelare lo stato del sistema. Il pattern di guardia standard usato in ogni handler:

```cpp
#if ESP3D_AUTHENTICATION_FEATURE
if (msg->authentication_level == ESP3DAuthenticationLevel::guest) {
    dispatchAuthenticationError(msg, COMMAND_ID, json);
    return;
}
#endif
```

Come viene assegnato il livello per trasporto: [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md), [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md). Sui canali di comando (telnet, `/wsdata`, dispositivo USB CDC, console UART0) il livello viene controllato su **ogni riga**: una riga di un guest viene rifiutata a meno che non sia un comando ESP, una password errata degrada al livello guest. Le sessioni Telnet e `/wsdata` scadono dopo il timeout di inattività `STREAM=` di `[ESP510]` (0 = nessuno, il valore predefinito); il dispositivo USB CDC e la console UART0 non hanno un record di sessione e mantengono il proprio livello tramite `checkCommandChannelLine()`. `DISABLE_SERIAL_AUTHENTICATION` (ON per impostazione predefinita) concede `admin` a ogni riga di classe seriale e disattiva anche l'autenticazione sul canale del dispositivo USB CDC (accesso fisico attendibile). `[ESP500]LOGOUT` chiude la sessione. Vedi [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).

---

## Riferimento dei comandi

I comandi sono raggruppati per area funzionale. Ogni gruppo viene compilato o escluso tramite flag di funzione CMake definiti in `CMakeLists.txt` e convertiti in definizioni del preprocessor C da `cmake/features.cmake`. Le esclusioni reciproche sono verificate in `cmake/sanity_check.cmake`.

Le descrizioni e le guard riportate di seguito provengono dal commento iniziale di ogni handler (`main/core/commands/espNNN.cpp`) e dai blocchi `#if` attorno al suo `case` in `ESP3DCommands::execute_internal_command()`. I nomi delle feature omittono il prefisso `ESP3D_` e il suffisso `_FEATURE`.

### Comandi di sistema

| Comando | Guard | Descrizione |
|---|---|---|
| `[ESP0]` | — | Help: elenca i comandi, oppure `[ESP0]<command>` per uno solo |
| `[ESP290]` | `DISPLAY` | Ritardo / pausa (ms) |
| `[ESP400]` | — | Ottieni tutte le impostazioni di ESP3D (JSON, admin) |
| `[ESP401]` | — | Imposta una impostazione: `P=<position> T=<type> V=<value>` |
| `[ESP402]` | `SD_CARD` + `UPDATE` | Ottieni / imposta "controlla aggiornamento all'avvio" (ON / OFF) |
| `[ESP420]` | — | Stato corrente, incluse "NVS usage" (`used / total entries (free, namespaces)`, partizione NVS predefinita; piena quando lo spazio libero raggiunge circa una pagina, 126 voci); `debug` aggiunge diagnostica (heap, `dbg:reset_reason`, variante di build…) |
| `[ESP421]` | `DISPLAY` | Statistiche del pool di memoria interna LVGL (totale / usato / picco / libero) |
| `[ESP444]` | — | `RESET` (impostazioni), `RESTART`, `FACTORY` (avvio all'app di fabbrica, build `FACTORY`; backup dell'otadata condiviso con il bootloader personalizzato di PiBot) |
| `[ESP800]` | — | Informazioni su firmware / destinazione; riceve anche `time=`, `version=`, `setup=` dalla WebUI |

### Radio e rete

| Comando | Guard | Descrizione |
|---|---|---|
| `[ESP100]` | `WIFI` o BT | Ottieni / imposta lo SSID STA, o il nome del dispositivo BT (`WIFI=` / `BTSERIAL=` / `BTBLE=`) |
| `[ESP101]` | `WIFI` o BT | Imposta la password STA, o la password BT (`WIFI=` / `BTSERIAL=` / `BTBLE=`) |
| `[ESP102]` | `WIFI` | Modalità IP STA (DHCP / STATIC) |
| `[ESP103]` | `WIFI` | IP statico STA / maschera / gateway / DNS |
| `[ESP104]` | `WIFI` | Modalità di fallback STA all'avvio: `BT`, `WIFI-SETUP` (prima `CONFIG`), `OFF`, `STA` |
| `[ESP105]` / `[ESP106]` | `WIFI` | SSID AP / password AP |
| `[ESP107]` / `[ESP108]` | `WIFI` | IP AP / canale AP |
| `[ESP109]` | `WIFI` | Riconnessione STA dal fallback di setup (ON / OFF): il task di rete cerca lo SSID STA ogni 2 minuti finché nessuna stazione usa l'AP di setup |
| `[ESP110]` | — | Modalità radio all'avvio: `BT`, `WIFI-SETUP` (prima `CONFIG`), `STA`, `AP`, `OFF`. Salvata in NVS e applicata in modo asincrono dal task di rete: `ok` significa accettata, verifica con `[ESP111]` o la schermata di stato della connessione |
| `[ESP111]` | `WIFI` | IP corrente (`ALL` per i dettagli) |
| `[ESP112]` | — | Hostname |
| `[ESP114]` | — | Stato della radio all'avvio (ON / OFF) |
| `[ESP115]` | — | Stato immediato della rete (ON / OFF), applicato in modo asincrono come `[ESP110]` |
| `[ESP410]` | `WIFI` o BT | Scansione: AP WiFi o dispositivi BT (`WIFI` / `BTSERIAL` / `BTBLE`) |

### Servizi web

| Comando | Guard | Descrizione |
|---|---|---|
| `[ESP120]` / `[ESP121]` | `HTTP` | Stato / porta HTTP (porte `HTTP=` / `HTTPS=`) |
| `[ESP160]` | `HTTP` + `WS_SERVER_SERVICE` | Stato del server WebSocket: ON / OFF / CLOSE |
| `[ESP190]` | `HTTP` + `WEBDAV_SERVICES` | Stato WebDAV |

### Trasporti CNC-over-IP

| Comando | Guard | Descrizione |
|---|---|---|
| `[ESP130]` / `[ESP131]` | `SOCKET_SERVER` | Stato / porta del server socket (telnet) |
| `[ESP132]` / `[ESP133]` | `SOCKET_CLIENT` o `WS_CLIENT_SERVICE` | Indirizzo di destinazione del client (IP o nome host) / porta |
| `[ESP134]` | `SOCKET_CLIENT` o `WS_CLIENT_SERVICE` | Stato del client CNC-over-IP (ON / OFF), simmetrico a `[ESP130]` |
| `[ESP135]` | `WS_CLIENT_SERVICE` | Sottoprotocollo del client WebSocket (0 nessuno, 1 webui-v3, 2 esp3d-v1, 3 arduino) |
| `[ESP455]` | `IP_CNC_CLIENT` + `MDNS` | Individua i servizi CNC-over-IP tramite mDNS (`_telnet._tcp`, `_ws._tcp`) |

Vedi [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) per il modello del ciclo di vita del trasporto.

### Ora `[TIMESTAMP]`

| Comando | Descrizione |
|---|---|
| `[ESP140]` | Sincronizza / imposta / ottieni l'ora: server NTP `srv1..3`, fuso orario, `sync` |

### Fotocamera `[HTTP + CAMERA]`

| Comando | Descrizione |
|---|---|
| `[ESP170]` | Imposta un parametro della fotocamera / elenca tutti i valori |
| `[ESP171]` | Salva un frame in un percorso / nome di file |

#### ESP171 — Istantanea della fotocamera

```
[ESP171] path=<target_path> filename=<target_filename> pwd=<password>
```

- Entrambi i parametri sono opzionali. Valori predefiniti: path = data odierna (`YYYY-MM-DD`), filename = timestamp Unix + `.jpg`.
- Le date vengono calcolate con `localtime_r()` — richiede `ESP3D_TIMESTAMP_FEATURE` o un orologio di sistema valido.
- Restituisce l'errore `"No camera initialized"` se `esp3d_camera.started()` restituisce false.
- Delega l'acquisizione effettiva a `esp3d_camera.handle_snap()`.
- Autenticazione minima: `user`.

### Scheda SD `[SD_CARD]`

| Comando | Guard | Descrizione |
|---|---|---|
| `[ESP200]` | — | Stato della scheda SD; `RELEASE`, `REFRESH` |
| `[ESP202]` | `SD_INTERFACE_TYPE == 0` (SPI) | Fattore di velocità SD (1 2 4 6 8 16 32) |

### Sensore `[SENSOR]`

| Comando | Descrizione |
|---|---|
| `[ESP210]` | Tipo di sensore, intervallo e valore corrente |

### Display / UI `[DISPLAY]`

| Comando | Guard | Descrizione |
|---|---|---|
| `[ESP214]` | `HAS_STATUS_BAR` | Scrive un testo nella barra di stato dello schermo |
| `[ESP216]` | `SNAPSHOT` | Snapshot dello schermo: `SNAP [name=<file>]` (`/screenshots/<file>.raw`, altrimenti `/snapshot<millis>.raw`) |
| `[ESP250]` | `BUZZER` | Riproduce un suono: `F=<frequency> D=<duration>` |
| `[ESP270]` | `BRIGHTNESS_CONTROL` | Luminosità (0–100) |
| `[ESP280]` | — | Orientamento (0 / 90 / 180 / 270) |
| `[ESP281]` | — | Tema (1..THEME_COUNT) |
| `[ESP460]` | — | Lingua dell'interfaccia; `DUMP` produce un modello di pacchetto di traduzione (tutte le etichette) |

### Lua `[LUA_INTERPRETER]`

| Comando | Descrizione |
|---|---|
| `[ESP300]` | Esegue uno script Lua in modo asincrono (admin) |
| `[ESP301]` | Stato dello script; `action=PAUSE` / `RESUME` / `ABORT` |

### Discovery `[MDNS]`

| Comando | Descrizione |
|---|---|
| `[ESP450]` | Elenca i dispositivi ESP3D trovati nella rete |

### Autenticazione `[AUTHENTICATION]`

| Comando | Descrizione |
|---|---|
| `[ESP500]` | Stato dell'autenticazione / accesso (`pwd=`); `[ESP500]LOGOUT` chiude la sessione |
| `[ESP510]` | Timeout di inattività della sessione in minuti (0–255, 0 = nessuna scadenza): `HTTP=` (sessione web) e `STREAM=` (telnet, `/wsdata`) |
| `[ESP550]` | Cambia la password dell'admin |
| `[ESP555]` | Cambia la password dell'utente |

### Notifiche `[NOTIFICATIONS]`

| Comando | Descrizione |
|---|---|
| `[ESP600]` | Invia una notifica |
| `[ESP610]` | Impostazioni delle notifiche: `type=` NONE / PUSHOVER / EMAIL / IFTTT / WHATSAPP / HOMEASSISTANT, token, impostazioni |

### File e streaming

| Comando | Guard | Descrizione |
|---|---|---|
| `[ESP700]` | — | Legge / trasmette / elabora un file (stream dell'host gcode) |
| `[ESP701]` | — | Interroga e controlla lo stream di `[ESP700]`: `action=PAUSE` / `RESUME` / `ABORT` / `ABORT_ALL` |
| `[ESP702]` | — | Script eseguiti quando lo stream viene messo in pausa / interrotto / ripreso |
| `[ESP710]` | — | Formatta il filesystem flash (`FORMATFS`) |
| `[ESP720]` | — | **Elenca il filesystem flash** |
| `[ESP730]` | — | Azione sul filesystem flash (`<Action>=<path>`) |
| `[ESP740]` | `SD_CARD` | **Elenca il filesystem SD** |
| `[ESP750]` | `SD_CARD` | Azione sul filesystem SD |
| `[ESP780]` | — | **Elenca il filesystem globale** |
| `[ESP790]` | — | Azione sul filesystem globale |

#### ESP720 — Elenco del filesystem flash

```
[ESP720] <path> json=<no> pwd=<password>
```

- Percorso predefinito: `/` (root della partizione flash).
- Richiede `flashFs.accessFS()` — blocca se un altro task detiene il mutex.
- Ciclo `readdir` a due passaggi: le directory vengono emesse per prime, i file in secondo luogo.
- Riporta: numero di file, numero di directory, spazio totale / usato / libero.
- Timestamp per file opzionali quando `ESP3D_TIMESTAMP_FEATURE` è abilitato.
- La risposta viene trasmessa in streaming come `head` → N × `core` → `tail` per evitare singole allocazioni di grandi dimensioni.
- Valori di spazio formattati da `esp3d_string::formatBytes()`.

#### ESP740 — Elenco del filesystem SD

```
[ESP740] <path> json=<no> pwd=<password>
```

- Stesso pattern di streaming a due passaggi di ESP720, usando `sd.accessFS()` / `sd.readdir()`.
- Spazio riportato come `uint64_t` (le schede SD possono superare i 4 GB).
- Stringhe di errore distinte: `"SD busy"` quando `sd.getState() == ESP3DSdState::busy`, `"No SD"` altrimenti.

#### ESP780 — Elenco del filesystem globale

```
[ESP780] <path> json=<no> pwd=<password>
```

- Opera su `ESP3DGlobalFileSystem` — il VFS unificato che instrada i percorsi verso Flash o SD in base al prefisso di mount.
- Usa un blocco sensibile al percorso: `globalFs.accessFS(path)` / `globalFs.releaseFS(path)`.
- Stesso formato di output di ESP720/ESP740; la query dello spazio passa il percorso per la risoluzione per mount.
- Stringa di errore in caso di fallimento: `"Filesystem not available"`.

### Seriale, USB e client di output

| Comando | Guard | Descrizione |
|---|---|---|
| `[ESP900]` | `SERIAL` | Stato della comunicazione seriale: ENABLE / DISABLE |
| `[ESP901]` | — | Baud rate seriale (UART0; `UART0=` esplicito) |
| `[ESP902]` | `USB_SERIAL` | Baud rate seriale USB (host OTG) |
| `[ESP935]` | `USB_CDC_DEVICE` | Client dispositivo USB CDC nativo: ENABLE / DISABLE (ha effetto al prossimo avvio) / CLOSE (si ferma fino all'avvio o a ENABLE) |
| `[ESP950]` | BT, seriale USB, socket… | Client di output predefinito: `SERIAL`, `USB-OTG` (prima era `USB`, ancora accettato), `USB-CDC`, `BTSERIAL`, `BTBLE`, `SOCKET`, `WSOCK`, `UARTEXT` |

### Suono `[BUZZER]`

| Comando | Descrizione |
|---|---|
| `[ESP910]` | Stato del suono: ENABLE / DISABLE |

---

## Elenco delle directory — Flusso di dati in streaming

ESP720, ESP740 ed ESP780 condividono uno schema interno identico. Questo è il flusso canonico che usa ESP720 come esempio:

```
ESP720 called
      │
      ▼
flashFs.accessFS() ─── fail ──► dispatchAnswer(error)
      │
      ▼
flashFs.opendir(path) ── fail ──► dispatchAnswer("Cannot open")
      │
      ▼
dispatch(msg, head)
    "Directory on Flash : /\n"  or  JSON header with path
      │
      ▼
flashFs.getSpaceInfo()
      │
      ▼
readdir pass 1 — directories only
  for each DT_DIR entry:
      dispatch(newMsg, core)
          "[dirname]\n"  or  JSON dir object  {"name":"…","size":"-1"}
      │
      ▼
flashFs.rewinddir()
      │
      ▼
readdir pass 2 — files only
  for each non-DT_DIR entry:
      flashFs.stat()   ← size + mtime
      dispatch(newMsg, core)
          "name  date  size\n"  or  JSON file object
      │
      ▼
dispatch(newMsg, tail)
    totals + space summary  or  JSON closing with total/used/occupation
      │
      ▼
flashFs.closedir()
flashFs.releaseFS()
```

---

## Stato dei comandi indicizzato per transport

Il modulo mantiene `_lastESP3DCmdOrigin` (un `ESP3DClientType`) per tracciare quale transport ha inviato il comando `[ESPxxx]` più recente. Questo evita che un newline finale arrivato su un transport (ad es. Serial) venga inghiottito perché un transport diverso (ad es. BT) ha appena completato un comando.

L'handler RX di ogni transport viene eseguito in un singolo task dedicato, quindi lo stato indicizzato per origine elimina l'intreccio tra transport diversi. L'enum è grande un byte, quindi letture e scritture non si corrompono senza un lock esplicito.

---

## Priorità dei messaggi

I comandi iniettati dall'UI della pulsantiera (task LVGL) usano `ESP3DMessagePriority::high` e vengono inseriti all'inizio della coda TX tramite `addFrontTxData()`. I comandi che arrivano da un terminale remoto usano la priorità normale e vengono accodati in fondo con `addTxData()`.

Vedi [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) per il modello completo delle priorità.

---

## Dipendenze dai componenti

| Dipendenza | Usata per |
|---|---|
| `ESP3DClient` / `ESP3DMessage` (`esp3d_core.md`) | Gestione della coda base dei messaggi, `copyMsgInfos()`, `newMsg()` |
| `ESP3DAuthentication` | Applicazione dei livelli, token di sessione |
| `ESP3DSettings` (`esp3d_core.md`) | Lettura/scrittura delle impostazioni basate su NVS per ESP400/ESP401 e impostazioni per singolo comando |
| `ESP3DValues` (`values.md`) | Pubblicazione degli aggiornamenti dei valori a runtime osservabili dall'UI |
| `ESP3DFlash` | Operazioni FS sulla flash interna (ESP700–ESP730) |
| `ESP3DSD` | Operazioni FS sulla scheda SD (ESP740, ESP750) |
| `ESP3DGlobalFileSystem` | VFS unificata (ESP780, ESP790) |
| `esp3d_camera` | Snapshot della fotocamera (ESP171) |
| `ESP3DSound` (`esp3d_sound`, [buzzer.md](buzzer.md)) | Riproduzione audio e stato di abilitazione (ESP250, ESP910) |
| `UIManager` / LVGL | Barra di stato, tema, lingua (ESP214, ESP280, ESP281) |
| `ESP3DmDNS` | Discovery dei servizi (ESP450, ESP455) |
| `ESP3DNotificationsService` | Notifiche push (ESP600, ESP610) |
| `TimeService` | Sincronizzazione NTP, timestamp (ESP140, elenchi di file) |
| `EspLuaEngine` (`lua_engine.md`) | Esecuzione di script Lua (ESP300, ESP301) |
| `esp3d_log` | `esp3d_log()` / `esp3d_log_e()` in tutti gli handler |

---

## Riferimento delle feature flag

| Define del preprocessor C | Comandi abilitati |
|---|---|
| `ESP3D_WIFI_FEATURE` | ESP100–109, ESP111, ESP410 (ESP110, ESP112, ESP114, ESP115 sono sempre compilati) |
| `ESP3D_BT_SERIAL_FEATURE` oppure `ESP3D_BT_BLE_FEATURE` | ESP100, ESP101, ESP410, ESP950 |
| `ESP3D_HTTP_FEATURE` | ESP120, ESP121, ESP160, ESP170, ESP171, ESP190 |
| `ESP3D_SOCKET_SERVER_FEATURE` | ESP130, ESP131 |
| `ESP3D_SOCKET_CLIENT_FEATURE` oppure `ESP3D_WS_CLIENT_SERVICE_FEATURE` | ESP132–134 |
| `ESP3D_WS_CLIENT_SERVICE_FEATURE` | ESP135 |
| `ESP3D_TIMESTAMP_FEATURE` | ESP140; timestamp dei file in ESP720/ESP740/ESP780 |
| `ESP3D_CAMERA_FEATURE` | ESP170, ESP171 |
| `ESP3D_WEBDAV_SERVICES_FEATURE` | ESP190 |
| `ESP3D_SD_CARD_FEATURE` | ESP200, ESP202, ESP402, ESP740, ESP750 |
| `ESP3D_SENSOR_FEATURE` | ESP210 |
| `ESP3D_DISPLAY_FEATURE` | ESP214, ESP216, ESP250, ESP270, ESP280, ESP281, ESP290, ESP421, ESP460 |
| `ESP3D_HAS_STATUS_BAR` | ESP214 |
| `ESP3D_SNAPSHOT_FEATURE` | ESP216 |
| `ESP3D_BUZZER_FEATURE` | ESP250, ESP910 |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | ESP270 |
| `ESP3D_AUTHENTICATION_FEATURE` | ESP500, ESP510, ESP550, ESP555; guardia di autenticazione in tutti gli handler |
| `ESP3D_NOTIFICATIONS_FEATURE` | ESP600, ESP610 |
| `ESP3D_USB_SERIAL_FEATURE` | ESP902, ESP950 |
| `ESP3D_USB_CDC_DEVICE_FEATURE` | ESP935; valore `USB-CDC` di ESP950 |
| `ESP3D_SERIAL_FEATURE` | ESP900 |
| `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` | ESP402 |
| `ESP3D_MDNS_FEATURE` | ESP450 |
| `ESP3D_IP_CNC_CLIENT_FEATURE` + `ESP3D_MDNS_FEATURE` | ESP455 |
| `ESP3D_LUA_INTERPRETER_FEATURE` | ESP300, ESP301 |
| `ESP3D_FACTORY_FEATURE` | valore `FACTORY` di ESP444 (`rebootToFactory()`) |
| `SD_INTERFACE_TYPE == 0` | ESP202 |
| `ESP3D_UART_EXT_FEATURE` | ESP950 |

Le regole dei vincoli di build sono applicate in `cmake/sanity_check.cmake` — ad esempio, `SOCKET_CLIENT_SERVICE` e `WEBUI_SERVER` sono mutuamente esclusivi. Vedi `docs/features/feature_resource_matrix.md` e `docs/features/features.md` per la matrice completa SKU × feature.

---

## Documentazione correlata

| Documento | Contenuto |
|---|---|
| [esp3d_core.md](esp3d_core.md) | `ESP3DClient`, `ESP3DMessage`, `ESP3DSettings`, `ESP3DX` — i tipi di piattaforma principali su cui questo modulo si basa |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo di vita del transport, codici di stato, assegnazione del livello di autenticazione per transport |
| [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Dettagli sulla coda dei comandi ad alta priorità rispetto a quella normale |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Come i messaggi non-ESP (GCode) vengono inoltrati dal processore dei comandi |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Macchina a stati per lo streaming GCode che funziona in parallelo alla dispatch dei comandi |
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | Locking dell'accesso SD usato da ESP740/ESP750 |
| [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | Framing dei comandi WebSocket e protocollo JSON emesso da questo modulo |
| [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | Ciclo di vita completo del servizio di autenticazione |
