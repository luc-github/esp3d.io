---
title: "Modulo Network & Web Services"
---

# Modulo Network & Web Services

## Introduzione

Il modulo **Network & Web Services** è il livello di connettività centrale del firmware della pulsantiera CNC Pibot. Gestisce l'intero ciclo di vita radio — dal bring-up hardware grezzo ai servizi di livello applicativo che permettono alla pulsantiera di comunicare con un controller CNC, servire una WebUI e annunciarsi sulla rete locale.

Il modulo viene eseguito all'interno di un singolo task FreeRTOS dedicato su **Core 0**, protetto da un mutex binario. Tutti i sottoservizi (server HTTP, server WebSocket, mDNS, SSDP, autenticazione, NTP, notifiche e trasporti CNC) vengono avviati **solo dopo che l'interfaccia radio selezionata è completamente operativa**, garantendo un'inizializzazione stabile nei vincoli di memoria ristretti dell'ESP32.

### Responsabilità principali

| Responsabilità | Proprietario |
|---|---|
| Macchina a stati della modalità radio (WiFi / Bluetooth / disattivata) | `ESP3DNetwork` |
| Ciclo di vita del task FreeRTOS e mutex | `ESP3DXNetwork` / `networkTask` |
| Connessione WiFi STA, riconnessione, IP statico | `ESP3DWifiClient` |
| Modalità di provisioning WiFi AP | `ESP3DWifiClient` |
| Bluetooth Classic SPP (profilo seriale) | `ESP3DBTSerialClient` |
| Bluetooth BLE (client GATT) | `ESP3DBTBleClient` |
| Server HTTP / HTTPS e handler REST | `ESP3DHttpService` |
| Server WebSocket — canale WebUI | `ESP3DWebUiService` |
| Server WebSocket — canale dati binari | `ESP3DWsDataService` |
| Annunci e scansione mDNS / Bonjour | `ESP3DmDNS` |
| Discovery dei dispositivi SSDP / UPnP | `ESP3Dssdp` |
| Autenticazione basata su sessione | `ESP3DAuthenticationService` |
| Sincronizzazione dell'ora NTP | `TimeService` |
| Notifiche push (Telegram, email, ecc.) | `ESP3DNotificationsService` |
| Trasporto CNC su socket TCP (stile Telnet) | `ESP3DSocketClient` |
| Trasporto CNC WebSocket | `ESP3DWebsocketClient` |

---

## Architettura del modulo

```mermaid
graph TB
    subgraph "Core 0 · Task di rete"
        XNet["ESP3DXNetwork\nTask Launcher"]
        NT["networkTask\nFreeRTOS task"]
        SEM["xNetworkSemaphore\nBinary Mutex"]
        NET["ESP3DNetwork\nRadio Orchestrator"]
        SVC["ESP3DNetworkServices\nServices Manager"]
    end

    subgraph "Livello radio"
        WIFI["ESP3DWifiClient\nSTA + AP"]
        BTS["ESP3DBTSerialClient\nBluetooth SPP"]
        BLE["ESP3DBTBleClient\nBluetooth BLE"]
    end

    subgraph "Application Services (Solo WiFi)"
        HTTP["ESP3DHttpService\nHTTP / HTTPS Server"]
        WSUI["ESP3DWebUiService\nWebSocket - WebUI"]
        WSDT["ESP3DWsDataService\nWebSocket - Data"]
        MDNS["ESP3DmDNS\nmDNS / Bonjour"]
        SSDP["ESP3Dssdp\nSSDP / UPnP"]
        AUTH["ESP3DAuthenticationService\nSession Auth"]
        NTP["TimeService\nNTP"]
        NOTIF["ESP3DNotificationsService\nPush Notifications"]
    end

    subgraph "CNC Transports (avviato dai servizi)"
        SC["ESP3DSocketClient\nTCP Raw Socket"]
        WSC["ESP3DWebsocketClient\nWebSocket Client"]
    end

    XNet -->|"esp3d_task_create_pinned\nCore 0"| NT
    NT --> SEM
    NT -->|"begin / handle"| NET
    XNet -->|"handle"| NET
    NET --> WIFI
    NET --> BTS
    NET --> BLE
    NET -->|"on WiFi ready"| SVC
    SVC --> HTTP
    SVC --> WSUI
    SVC --> WSDT
    SVC --> MDNS
    SVC --> SSDP
    SVC --> AUTH
    SVC --> NTP
    SVC --> NOTIF
    SVC --> SC
    SVC --> WSC
```

---

## Componenti principali

### `ESP3DXNetwork` — Lanciatore di task

**File:** `main/modules/network/esp3d_x_network.h` / `esp3d_x_network.cpp`

`ESP3DXNetwork` è il punto di ingresso chiamato da [`ESP3DX::begin()`](Core_Platform_and_Infrastructure.md) durante l'inizializzazione del firmware. Il suo unico compito è creare in modo vincolato (pin-create) il task FreeRTOS `networkTask` e poi delegare tutto il lavoro periodico a `ESP3DNetwork::handle()` attraverso il loop del task.

```cpp
bool ESP3DXNetwork::begin() {
    // Pins networkTask to NETWORK_TASK_CORE (Core 0)
    BaseType_t res = esp3d_task_create_pinned(networkTask, "tftNetwork",
                                              STACKDEPTH, NULL,
                                              TASKPRIORITY, &xHandle, TASKCORE);
}
```

L'istanza globale `esp3dXnetwork` è utilizzata internamente dal loop del task. Nessun altro modulo la chiama direttamente.

---

### `networkTask` — Corpo del task FreeRTOS

**File:** `main/modules/network/esp3d_x_network.cpp`

Questo è il loop principale per tutte le attività di rete. Esegue sul **Core 0** e non restituisce mai il controllo.

```mermaid
flowchart TD
    A([Avvio dell'attività]) --> B[Crea xNetworkSemaphore]
    B --> C{WIFI_FEATURE?}
    C -->|Sì| D[esp_netif_init\nesp_event_loop_create_default]
    C -->|No| E[esp3dNetwork.begin]
    D --> E
    E --> F{Ciclo infinito}
    F --> G[Attendi 10 ms]
    G --> H[Prendi il mutex]
    H --> I[esp3dXnetwork.handle]
    I --> J[esp3dNetwork.handle\nesp3d_sensor.handle]
    J --> K[Assegna mutex]
    K --> F
```

Il mutex (`xNetworkSemaphore`) serializza l'accesso concorrente. Qualsiasi altra task che chiama le API di rete deve acquisire prima questo semaforo.

---

### `ESP3DNetwork` — Orchestratore radio

**File:** `main/modules/network/esp3d_network.h`

`ESP3DNetwork` è un **singleton finale** (`esp3dNetwork`) che possiede la macchina a stati delle modalità radio. Seleziona quale back-end radio è attivo e gestisce tutte le transizioni di modalità.

#### Enum delle modalità radio

```mermaid
stateDiagram-v2
    [*] --> off : begin() / predefinito
    off --> wifi_sta : setMode(wifi_sta)
    off --> wifi_ap : setMode(wifi_ap)
    off --> wifi_ap_config : setMode(wifi_ap_config)
    off --> wifi_ap_limited : setMode(wifi_ap_limited)
    off --> bluetooth_serial : setMode(bluetooth_serial)
    off --> bluetooth_ble : setMode(bluetooth_ble)
    off --> none : setMode(none)

    wifi_sta --> off : setMode(off)
    wifi_ap --> off : setMode(off)
    wifi_ap_config --> off : setMode(off)
    wifi_ap_limited --> off : setMode(off)
    bluetooth_serial --> off : setMode(off)
    bluetooth_ble --> off : setMode(off)
    none --> off : setMode(off)

    wifi_sta --> wifi_ap : cambio modalità
    bluetooth_serial --> bluetooth_ble : cambio modalità
```

| `ESP3DRadioMode` | Valore | Descrizione |
|---|---|---|
| `off` | 0 | Radio disabilitata |
| `wifi_sta` | 1 | WiFi Station — si connette a un AP esistente |
| `wifi_ap` | 2 | WiFi Access Point — ospita la propria rete |
| `wifi_ap_config` | 3 | Configurazione AP WiFi / captive portal |
| `bluetooth_serial` | 4 | Bluetooth Classic (profilo SPP) |
| `bluetooth_ble` | 5 | Bluetooth Low Energy (GATT) |
| `wifi_ap_limited` | 6 | WiFi AP con funzionalità limitate |
| `none` | 7 | Radio inizializzata ma inattiva |

**Validazione all'avvio (a14):** una modalità radio letta da NVS che non è un valore valido (ad esempio 255, salvato da `[ESP110]WIFI-STA` prima che l'impostazione venisse convalidata) viene sostituita con quella predefinita invece di lasciare la radio in uno stato indefinito.

**Riconnessione STA dal fallback di configurazione (`[ESP109]`, a14):** quando un avvio `wifi_sta` non riesce e l'AP di configurazione (`wifi_ap_config`) viene avviato come fallback, `_in_sta_fallback` viene impostato (e `"Waiting for STA network"` viene inviato a tutti i client quando l'impostazione `esp3d_sta_fallback_retry` è attiva). Ogni 2 minuti (`STA_FALLBACK_RETRY_INTERVAL_MS`) `handleStaFallbackRetry()`, sul task di rete, cerca lo SSID STA configurato (bloccante, circa 2 s, filtrato su quello SSID, così non viene mantenuta alcuna lista di AP in RAM), in modalità APSTA così che l'AP continui a funzionare. Quando lo SSID è visibile invia `"STA network found, reconnecting"` e chiama `setMode(wifi_sta)`; se il tentativo non riesce, `setMode()` torna all'AP di configurazione come all'avvio. Il tentativo viene saltato mentre una station usa l'AP di configurazione (una scansione cambia canale), mentre è in corso un'altra scansione (la schermata WiFi Scan e `[ESP410]` passano da sole in APSTA), quando l'impostazione è disattivata, oppure quando la modalità radio salvata non è `wifi_sta`. Qualsiasi altro cambio di modalità azzera `_in_sta_fallback`.

> ⚠️ **Esclusione reciproca:** WiFi e Bluetooth non possono funzionare simultaneamente su questo hardware (nessuna PSRAM). `cmake/sanity_check.cmake` lo verifica in fase di build. Vedi [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

#### Metodi principali

| Metodo | Descrizione |
|---|---|
| `begin()` | Legge la modalità dalle impostazioni NVS, avvia il back-end radio configurato |
| `handle()` | Chiamato ogni 10 ms — interroga il trasporto attivo e innesca gli aggiornamenti dei servizi |
| `end()` | Arresta tutti i servizi attivi e la radio |
| `setMode(mode, restart)` | Cambio di modalità sincrono; arresta la modalità corrente, avvia la nuova |
| `setModeAsync(mode)` | Pubblica un cambio di modalità da eseguire al tick successivo di `handle()` (sicuro anche dalle callback). `_async_radio_mode` è un `std::atomic`, consumato con `exchange(none)`, quindi una richiesta pubblicata mentre `handle()` sta consumando la precedente non viene mai persa (a14) |
| `radioIsCncLink()` (statico, a14) | `true` quando il client di output CNC passa dalla radio (client socket / WebSocket, seriale BT / BLE). Solo in quel caso i livelli radio (WiFi, rete, servizi di rete) possono scrivere `connection_status` / `server_status`; con un output seriale / UART Ext / USB la radio serve per l'accesso remoto o di debug e quei valori appartengono al trasporto CNC. Le scritture dei livelli radio passano da `setCncLinkStatus()` |
| `getLocalIp()` | Restituisce `ESP3DIpInfos` (IP + DNS) dell'interfaccia STA attiva |
| `getBTMac()` | Restituisce la stringa dell'indirizzo MAC Bluetooth |

---

### `ESP3DNetworkServices` — Gestore dei servizi

**File:** `main/modules/network/esp3d_network_services.h`

`ESP3DNetworkServices` avvia tutti i servizi di livello applicativo quando lo stack WiFi è pronto. Usa un **avvio differito** con scadenze assolute per assorbire il ritardo di acquisizione dell'IP WiFi ed evitare polling stretti.

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant SVC as ESP3DNetworkServices
    participant AUTH as Autenticazione
    participant HTTP as Servizio HTTP
    participant WS as Servizi WebSocket
    participant MDNS as mDNS
    participant SSDP as SSDP
    participant NTP as Servizio ora
    participant NOTIF as Notifiche

    NET->>SVC: begin() [dopo l'acquisizione dell'IP]
    SVC->>AUTH: begin()
    SVC->>HTTP: begin()
    HTTP->>WS: registra i handler WebSocket
    SVC->>NTP: begin()
    SVC->>NOTIF: begin()
    Note over SVC,MDNS: Differito ~500 ms (evita race condition lwIP)
    SVC-->>MDNS: begin() [dopo la scadenza]
    Note over SVC,SSDP: Differito ~500 ms
    SVC-->>SSDP: begin() [dopo la scadenza]
    Note over SVC: Socket / WS client started\nif SOCKET_CLIENT / WS_CLIENT feature ON
    SVC-->>SVC: SocketClient / WsClient begin()
```

Lo stato di avvio differito è tracciato per singolo servizio con flag booleani e timestamp di scadenza `int64_t`:

```cpp
// Excerpt from ESP3DNetworkServices private members
bool _mdns_defer_pending;
std::int64_t _mdns_defer_deadline_ms;
bool _ssdp_defer_pending;
std::int64_t _ssdp_defer_deadline_ms;
#if ESP3D_SOCKET_CLIENT_FEATURE
bool _socket_client_defer_pending;
std::int64_t _socket_client_defer_deadline_ms;
#endif
```

> ℹ️ `esp3dNetworkServices` viene istanziato solo quando `ESP3D_WIFI_FEATURE` è abilitato.

---

## Sottomodulo WiFi

**File:** `main/modules/wifi/esp3d_wifi_client.h`, `esp3d_wifi_sta.cpp`, `esp3d_wifi_ap.cpp`

`ESP3DWifiClient` (global `esp3dWifiClient`) gestisce sia le netif STA sia quelle AP tramite il driver WiFi di ESP-IDF. Un singolo gruppo di eventi FreeRTOS (`_s_wifi_event_group`) sincronizza lo stato della connessione con il task di rete.

### Flusso di connessione WiFi STA

```mermaid
sequenceDiagram
    participant NW as ESP3DNetwork
    participant WC as ESP3DWifiClient
    participant EVT as wifi_sta_event_handler
    participant VAL as ESP3DValues

    NW->>WC: connect()
    WC->>WC: esp_wifi_start()
    EVT-->>VAL: connection_status = "T"
    EVT->>WC: esp_wifi_connect()
    alt IP ottenuto (IP_EVENT_STA_GOT_IP)
        EVT-->>VAL: connection_status = "C"
        EVT->>WC: Imposta WIFI_CONNECTED_BIT
        WC-->>NW: connect() restituisce true
        NW->>NW: esp3dNetworkServices.begin()
    else Autenticazione non riuscita (password errata)
        EVT-->>VAL: connection_status = "A"
        EVT->>WC: disableAutoReconnect()
        EVT->>WC: Imposta WIFI_FAIL_BIT
        WC-->>NW: connect() restituisce false
    else Disconnessione / nuovo tentativo
        EVT-->>VAL: connection_status = "?"
        EVT->>WC: esp_wifi_connect() [ciclo di tentativi]
    else Numero massimo di tentativi superato
        EVT->>WC: Imposta WIFI_FAIL_BIT
        WC-->>NW: connect() restituisce false
    end
```

### Valori dello stato della connessione

Pubblicato in [`ESP3DValues`](Core_Platform_and_Infrastructure.md) (`ESP3DValuesIndex::connection_status`) e consumato dal livello dell'interfaccia (vedi [UI Framework & Screens](UI_Framework_and_Screens.md)). Dalla versione a14 sono i livelli WiFi e di rete a scriverlo (e `server_status`) solo quando la radio è il collegamento CNC (`ESP3DNetwork::radioIsCncLink()`); altrimenti sono il trasporto CNC a possedere entrambi i valori.

| Valore | Significato | Attivazione |
|---|---|---|
| `"U"` | Non connesso — nessuna radio attiva | `ESP3DNetwork::startNoRadioMode()` |
| `"T"` | In tentativo — connessione STA in corso | gestore `WIFI_EVENT_STA_START` |
| `"C"` | Connesso — IP acquisito, servizi in esecuzione | gestore `IP_EVENT_STA_GOT_IP` |
| `"?"` | Sconosciuto / perso — nuovo tentativo o timeout | `WIFI_EVENT_STA_DISCONNECTED` / `IP_EVENT_STA_LOST_IP` |
| `"A"` | Autenticazione non riuscita — password errata, nessun altro tentativo | `WIFI_REASON_AUTH_FAIL` / `WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT` |

### Logica di riconnessione automatica

```mermaid
flowchart LR
    A[Evento DISCONNECTED] --> B{motivo?}
    B -->|AUTH_FAIL o\n4WAY_TIMEOUT| C[disableAutoReconnect\nstatus = A\nImposta FAIL_BIT]
    B -->|altro| D{autoReconnect\ndisabilitato?}
    D -->|sì| E[Resta disconnesso\nstatus = ?]
    D -->|no| F{retry_num <\nMAX_RETRY?}
    F -->|sì| G[esp_wifi_connect\nretry_num++]
    F -->|no| H[Imposta FAIL_BIT\nstatus = ?\nretry_num = 0]
```

`disableAutoReconnect()` viene impostato anche da `userDisconnect()` (disconnessione avviata dall'utente tramite l'interfaccia). Viene azzerato a ogni evento `WIFI_EVENT_STA_START`, così che i cambi di modalità espliciti e i riavvii funzionino normalmente.

### Struttura `ESP3DIpInfos`

```cpp
struct ESP3DIpInfos {
    esp_netif_ip_info_t ip_info;    // IP / netmask / gateway
    esp_netif_dns_info_t dns_info;  // Primary DNS
};
```

Popolato da `ESP3DWifiClient::getLocalIp()` e utilizzato dal servizio HTTP, da mDNS e da SSDP.

---

## Sottomoduli Bluetooth

> ⚠️ WiFi e Bluetooth sono **mutuamente esclusivi** su questa piattaforma. Il sistema di build CMake vieta di abilitarli contemporaneamente.

### Bluetooth Classic SPP — `ESP3DBTSerialClient`

**File:** `main/modules/bt_serial/`  
Vedi [Trasporti di comunicazione](Communication_Transports.md) per i dettagli completi sui trasporti.

Il client implementa una macchina a quattro stati per la connessione e condivide gli schemi di comando di inizializzazione / riconnessione automatica comuni a tutti i trasporti CNC:

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED
    DISCONNECTED --> CONNECTING : connect()
    CONNECTING --> STABILIZING : SPP_OPEN_EVT
    STABILIZING --> CONNECTED : ritardo di stabilizzazione (500 ms)
    CONNECTED --> DISCONNECTED : SPP_CLOSE_EVT / errore
    CONNECTING --> DISCONNECTED : AUTH_FAIL / timeout
```

Dettagli chiave dell'implementazione:
- `sendInitCommand()` inviato una volta dopo la transizione `STABILIZING → CONNECTED`
- Buffer RX di ricomposizione delle righe con timeout di flush di 1 500 ms (uguale a quello della seriale UART)
- Throttle di 5 000 ms sui tentativi di invio dei comandi di inizializzazione
- Protezione `pthread_mutex_t` per la coda TX, la coda RX, il buffer RX e lo stato della connessione

### Bluetooth BLE — `ESP3DBTBleClient`

**File:** `main/modules/bt_ble/`  
Vedi [Trasporti di comunicazione](Communication_Transports.md) per i dettagli completi sui trasporti.

- Implementa GATTC (client) per connettersi a un controller CNC che pubblicizza un servizio UART-over-BLE
- Negoziazione MTU (23 byte predefiniti, massimo 247 byte per i moduli BTT)
- Stesso schema di riconnessione automatica e protocollo dei comandi di inizializzazione rispetto a BT Serial

---

## Servizio HTTP

**File:** `main/modules/http/`

`ESP3DHttpService` (global `esp3dHttpService`) è un server basato su `httpd` di ESP-IDF che serve la WebUI integrata, espone l'interfaccia comandi REST e gestisce gli upgrade WebSocket sia per il canale dell'interfaccia sia per quello dei dati.

### Handler URL registrati

| Percorso | Metodo/i | Descrizione |
|---|---|---|
| `/` | GET | Reindirizzamento alla radice verso l'indice della WebUI |
| `/command` | GET / POST | Esecuzione di comandi ESP3D |
| `/config` | GET | Esportazione della configurazione JSON |
| `/login` | POST | Login di sessione (autenticazione abilitata) |
| `/files` | GET / POST | Sfogliamento e upload del filesystem flash |
| `/sdfiles` | GET / POST | Sfogliamento e upload della scheda SD |
| `/updatefw` | POST | Aggiornamento OTA del firmware / partizione grezza |
| `/description.xml` | GET | Schema SSDP UPnP (SSDP abilitato) |
| `/favicon.ico` | GET | Favicon del browser |
| `/ws` | WS Upgrade | WebSocket — canale WebUI |
| `/wsdata` | WS Upgrade | WebSocket — canale dati binari |
| `/webdav/*` | DAV verbs | Accesso ai file WebDAV (WebDAV abilitato) |
| `/snap` | GET | Istantanea della fotocamera (fotocamera abilitata) |

### Contesti di upload dei file

Gli upload multi-parte vengono instradati tramite le struct `PostUploadContext`, una per ogni destinazione di upload, così che ciascuna destinazione possa fornire il proprio writer e il proprio gestore di completamento:

```cpp
struct PostUploadContext {
    esp_err_t (*writeFn)(const uint8_t *data, size_t datasize,
                         ESP3DUploadState state, const char *filename,
                         size_t filesize);
    esp_err_t (*nextHandler)(httpd_req_t *req);
    uint packetReadSize;
    uint packetWriteSize;
    std::list<std::pair<std::string, std::string>> args;
};
```

Destinazioni di upload: filesystem flash, scheda SD, firmware OTA, partizione grezza (`ui_resources`, ecc.).

### Cache PSRAM di WebUI

Quando la PSRAM è disponibile, `ESP3DWebUiPsramCache` precarica i file WebUI dalla flash nella PSRAM per servire le richieste HTTP più rapidamente. Se esistono entrambi, viene preferita la variante compressa `.gz` al file semplice. Dalla versione a14 è protetta da mutex, viene ricostruita prima di `httpd_start()` e le singole voci possono essere eliminate con `invalidate(path)`; vedi [http_service.md](http_service.md).

```mermaid
flowchart LR
    A["HTTP GET /index.html"] --> B{Cache hit\nin PSRAM?}
    B -->|sì| C[Serve directly\nfrom PSRAM]
    B -->|no| D[Stream from\nflash filesystem]
```

La cache viene ricostruita all'avvio del servizio e dopo le scritture sulla flash (upload, WebDAV); `invalidate()` elimina una voce obsoleta (upload WebSocket, `preferences.json`).

---

## Servizi WebSocket

**File:** `main/modules/websocket_server/`

Due servizi WebSocket sono registrati come handler sul server HTTP, differenziati dal percorso.

### `ESP3DWebUiService` — canale WebUI (`/ws`)

Eredita `ESP3DWsService`. Gestisce il canale comandi/stato in tempo reale utilizzato dall'interfaccia del browser integrato:
- Invia notifiche JSON ai client WebUI connessi tramite `pushNotification()`
- Elabora i comandi ESP3D in formato di testo dal browser alla pipeline CNC
- Valida le sessioni di autenticazione all'apertura del WebSocket

### `ESP3DWsDataService` — canale di dati binari (`/wsdata`)

Eredita `ESP3DWsService`. Implementa il protocollo binario V1 per il trasferimento di file:

```mermaid
sequenceDiagram
    participant C as WS Client
    participant S as ESP3DWsDataService

    C->>S: STATUS_REQUEST (frame binario)
    S->>C: Frame di stato

    C->>S: UPLOAD_START + nome file + dimensione
    loop per pacchetto
        S->>C: UPLOAD_PACKET_ACK (packet_id)
        C->>S: UPLOAD_PACKET (payload)
    end
    C->>S: UPLOAD_END
    S->>C: UPLOAD_ACK

    C->>S: DOWNLOAD_START + percorso
    loop per pacchetto
        S->>C: DOWNLOAD_PACKET (payload)
        C->>S: DOWNLOAD_PACKET_ACK
    end
    S->>C: DOWNLOAD_END
    C->>S: DOWNLOAD_END_ACK
```

Ogni client connesso viene monitorato da `ESP3DWebSocketInfos`:

```cpp
struct ESP3DWebSocketInfos {
    int socket_id;
    struct sockaddr_storage source_addr;
    char *buffer;
    uint buf_position;
    char session_id[25];   // populated when ESP3D_AUTHENTICATION_FEATURE is ON
};
```

Per la specifica completa del protocollo binario, vedi [`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md).

---

## Servizi di rilevamento

### mDNS — `ESP3DmDNS`

**File:** `main/modules/mdns/esp3d_mdns.h`

Registra la pulsantiera sulla rete locale con il nome host configurato e annuncia tutti i servizi attivi come record TXT mDNS. Fornisce inoltre un'API di scansione utilizzata da [`server_scan_screen`](UI_Framework_and_Screens.md) per individuare i dispositivi ESP3D vicini.

```mermaid
sequenceDiagram
    participant SVC as ESP3DNetworkServices
    participant DNS as ESP3DmDNS
    participant NET as Rete locale

    SVC->>DNS: begin() [rinviato ~500 ms dopo l'IP]
    DNS->>DNS: mdns_init()
    DNS->>DNS: registerDeviceInfoService()
    DNS->>DNS: registerAnnouncedServices()
    DNS->>NET: Annuncio _http._tcp, _esp3d._tcp, _device-info._tcp
    loop handle() a ogni ciclo
        DNS->>DNS: refreshAnnouncements() [se necessario]
    end
```

Metodi principali:

| Metodo | Descrizione |
|---|---|
| `begin()` | Inizializza mDNS e registra tutti i servizi |
| `refreshAnnouncements()` | Ri-registra dopo il riavvio di un servizio |
| `servicesScan(service, proto)` | Scansiona i peer `_esp3d._tcp` |
| `getRecord(pos)` | Restituisce un risultato di scansione tramite indice |
| `freeServiceScan()` | Libera la memoria dei risultati di scansione |

Per la documentazione completa sul record TXT, vedi [`docs/features/mdns.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md).

### SSDP — `ESP3Dssdp`

**File:** `main/modules/ssdp/esp3d_ssdp.h`, `components/SSDP_IDF/`

Implementa il protocollo UPnP Simple Service Discovery Protocol. Risponde ai pacchetti UDP multicast M-SEARCH su `239.255.255.255:1900` e fornisce la descrizione XML del dispositivo tramite l'endpoint HTTP `/description.xml`.

Il task SSDP è configurato tramite `ssdp_config_t`, con campi per UUID UPnP, nome amichevole, modello, produttore, URL di presentazione e descrizioni dei servizi.

> ⚠️ **Vincolo di build:** `SSDP_SERVICE` è **vietato** quando `SOCKET_CLIENT_SERVICE` è ATTIVO. Vedi `cmake/sanity_check.cmake` e [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## Servizio di autenticazione

**File:** `main/modules/authentication/`

`ESP3DAuthenticationService` gestisce l'autenticazione basata su sessione per tutti i client connessi (HTTP, WebSocket, socket server).

### Record di sessione

```cpp
struct ESP3DAuthenticationRecord {
    ESP3DAuthenticationLevel level;  // guest | user | admin
    int socket_id;
    ESP3DClientType client_type;     // http | ws_webui | ws_data | socket_server
    char session_id[25];
    int64_t last_time;               // last activity timestamp (ms)
};
```

### Ciclo di vita della sessione

```mermaid
flowchart TD
    A[Il client si connette] --> B["create_session_id\n(source_addr + socket_id)"]
    B --> C[createRecord\nlivello = guest]
    C --> D{"Login POST\ncon password"}
    D -->|pwd admin| E[updateRecord\nlivello = admin]
    D -->|pwd utente| F[updateRecord\nlivello = user]
    D -->|Errata| G[Restituisce 403 / non autenticato]
    E & F --> H{"handle() periodica"}
    H --> I[purgeExpiredSessions\nin base all'impostazione session_timeout]
    H --> J[Disconnessione del client]
    J --> K["clearSession\n(socket_id + client_type)"]
```

Le sessioni sono protette da `pthread_mutex_t _sessions_mutex` perché l'elenco è accessibile contemporaneamente dai thread worker di httpd, dal task del server socket, dal servizio WebSocket e da `handle()`.

Per i flussi di autenticazione dettagliati, consulta [`docs/architecture/authentication_lifecycle.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

---

## Servizio Time

**File:** `main/modules/time/esp3d_time_service.h`

`TimeService` (global `esp3dTimeService`) configura la sincronizzazione lwIP SNTP e gestisce l'orologio del dispositivo. Supporta fino a `CONFIG_LWIP_SNTP_MAX_SERVERS` server NTP e una stringa di fuso orario POSIX configurabile.

```mermaid
sequenceDiagram
    participant SVC as ESP3DNetworkServices
    participant TS as TimeService
    participant SNTP as lwIP SNTP

    SVC->>TS: begin()
    TS->>TS: updateTimeZone(fromsettings=true)
    TS->>SNTP: esp_sntp_init() + elenco server
    SNTP-->>TS: ora sincronizzata (callback asincrona)
    loop handle() periodicamente
        TS->>TS: getCurrentTime()
    end
```

---

## Servizio notifiche

**File:** `main/modules/notifications/esp3d_notifications_service.h`

`ESP3DNotificationsService` astrae più back-end di notifiche push dietro un'unica interfaccia `sendMSG(title, message)`. Il provider attivo viene selezionato dalle impostazioni durante `begin()`.

| Classe provider | Canale |
|---|---|
| `TelegramProvider` | Telegram Bot API |
| `EmailNotificationProvider` | email SMTP |
| `IFTTTProvider` | IFTTT Webhooks |
| `PushoverProvider` | Pushover |
| `HomeAssistantProvider` | Home Assistant REST |
| `WhatsAppProvider` | WhatsApp Business API |

La notifica automatica alla connessione è controllata dal flag `_autonotification`, impostabile tramite l'handler dei comandi HTTP.

Per i dettagli sull'architettura, vedi [`docs/architecture/notifications_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md).

---

## Trasporti di rete CNC

Questi trasporti vengono avviati da `ESP3DNetworkServices` quando la pulsantiera è configurata per raggiungere il controller CNC tramite WiFi. Solo uno può essere attivo alla volta.

### TCP Socket Client — `ESP3DSocketClient`

**File:** `main/modules/socket_client/esp3d_socket_client.h`  
Vedi [Trasporti di comunicazione](Communication_Transports.md) per i dettagli completi. Vedi anche [`docs/architecture/socket_client.md`](socket_client.md).

```mermaid
flowchart LR
    A[begin] --> B[Spawn RX task]
    B --> C{Connesso?}
    C -->|no| D["connectToServer()\nnon bloccante"]
    D --> E[Attesa crescente dei tentativi 5 s]
    E --> C
    C -->|sì| F["sendInitCommand()\n$I + a capo"]
    F --> G[Ciclo readSocket]
    G --> H{Dati ricevuti?}
    H -->|sì| I[pushMsgToRxQueue]
    H -->|no| J{"Idle > ping\ninterval?"}
    J -->|sì| K["Invia ? ping"]
    K --> G
    J -->|no| G
```

Funzionalità principali:
- Loop di riprova auto-ripristinabile all'interno del task RX (nessuna supervisione esterna necessaria)
- `stopAutoConnect()` impedisce la riconnessione quando cambiano SSID/password WiFi
- Contatore di backoff per gli errori ECONNRESET consecutivi, per dare al server Telnet il tempo di chiudere le sessioni obsolete
- Flag `_requires_explicit_connect` che condiziona l'avvio automatico

### WebSocket CNC Client — `ESP3DWebsocketClient`

**File:** `main/modules/websocket_client/esp3d_websocket_client.h`  
Vedi [Trasporti di comunicazione](Communication_Transports.md) per i dettagli completi.

- Si connette a un endpoint WebSocket sul controller CNC (host, porta e percorso configurabili)
- Utilizza il componente IDF `esp_websocket_client` con subprotocollo configurabile
- La `_chunk_queue` interna collega in modo sicuro la callback di evento IDF al task RX
- Condivide gli stessi pattern di comando di inizializzazione (`$I\n`) e di ping per inattività del client socket
- Il flag `stopAutoConnect()` / `_requires_explicit_connect` rispecchia l'API del client socket

> ⚠️ **Vincolo di build:** `WS_CLIENT_SERVICE` e `SOCKET_CLIENT_SERVICE` non possono coesistere con `WEBUI_SERVER`, `WS_SERVER_SERVICE` o `SSDP_SERVICE`. Vedi `cmake/sanity_check.cmake`.

---

## Flusso dei dati

### UI → rete → CNC (percorso dei comandi)

```mermaid
sequenceDiagram
    participant UI as Schermata UI\n(LVGL · Core 1)
    participant CMD as ESP3DCommands
    participant GH as GCodeHostService\n(Core 0)
    participant TR as Trasporto attivo\n(Seriale / BT / Socket / WS)
    participant CNC as Controller CNC

    UI->>CMD: dispatchCommand(gcode)
    CMD->>GH: accodamento (priorità normale / alta)
    GH->>TR: process(ESP3DMessage)
    TR->>CNC: byte grezzi tramite trasporto
    CNC-->>TR: riga di risposta
    TR->>CMD: pushMsgToRxQueue → dispatchResponse
    CMD->>UI: aggiorna ESP3DValues\n(posizione, stato, …)
```

Per la macchina a stati completa dell'host GCode e i dettagli sul controllo del flusso, vedi:
- [`docs/architecture/gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)
- [`docs/architecture/gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)

### Sequenza di avvio del servizio di rete

```mermaid
sequenceDiagram
    participant MAIN as main.cpp / app_main
    participant XN as ESP3DXNetwork
    participant NT as networkTask (Core 0)
    participant NET as ESP3DNetwork
    participant NSVC as ESP3DNetworkServices
    participant SVC as Singoli servizi

    MAIN->>XN: begin()
    XN->>NT: esp3d_task_create_pinned (Core 0)
    NT->>NT: Creazione xNetworkSemaphore
    NT->>NT: esp_netif_init + event_loop_create
    NT->>NET: begin()
    NET->>NET: Lettura della modalità da NVS
    NET->>NET: startWifiStaMode() [o BT / AP …]
    Note over NET: WiFi STA si connette, IP acquisito
    NET->>NSVC: begin()
    NSVC->>SVC: AUTH begin()
    NSVC->>SVC: HTTP begin()
    NSVC->>SVC: NTP begin()
    NSVC->>SVC: Notifications begin()
    Note over NSVC: ~500 ms rinviato
    NSVC-->>SVC: mDNS begin()
    NSVC-->>SVC: SSDP begin()
    Note over NSVC: rinviato se la funzione SOCKET/WS CLIENT è attiva
    NSVC-->>SVC: SocketClient / WsClient begin()
    loop Ogni 10 ms
        NT->>NET: handle()
        NET->>NSVC: handle()
        NSVC->>SVC: handle() per ogni servizio attivo
    end
```

---

## Diagramma di interazione tra i componenti

```mermaid
graph LR
    subgraph "Piattaforma principale"
        SETTINGS["ESP3DSettings\nNVS"]
        VALUES["ESP3DValues\nObservable"]
        CMDS["ESP3DCommands\nDispatcher"]
    end

    subgraph "Modulo di rete"
        NET["ESP3DNetwork"]
        NSVC["ESP3DNetworkServices"]
    end

    subgraph "UI Layer (Core 1)"
        UI["UIManager\nScreens"]
        SSCAN["WiFi / BT / Server\nSchermate di scansione"]
        SSET["Schermata impostazioni"]
    end

    subgraph "Integrazione CNC"
        GH["GCodeHostService"]
        HANDLER["GCodeHandlerService\nFluidNC / grbl / grblHAL"]
    end

    SETTINGS -->|"legge modalità / SSID / credenziali"| NET
    NET -->|"scrive connection_status"| VALUES
    VALUES -->|"notifica"| UI
    SSCAN -->|"setModeAsync()"| NET
    SSET -->|"setModeAsync()"| NET
    CMDS <-->|"ESP3DMessage"| NET
    NET <-->|"trasporto"| GH
    GH <-->|"risposte analizzate"| HANDLER
    HANDLER -->|"scrive posizioni / stato"| VALUES
```

---

## Configurazione della build

Il modulo di rete è interamente controllato da feature flag. Le opzioni si impostano in `CMakeLists.txt` e si validano in `cmake/sanity_check.cmake`.

### Feature flag

| Opzione CMake | Macro di guardia | Effetto |
|---|---|---|
| `WIFI_FEATURE` | `ESP3D_WIFI_FEATURE` | WiFi, HTTP, server WebSocket, mDNS, SSDP |
| `BT_SERIAL_FEATURE` | `ESP3D_BT_SERIAL_FEATURE` | Trasporto Bluetooth Classic SPP |
| `BT_BLE_FEATURE` | `ESP3D_BT_BLE_FEATURE` | Trasporto Bluetooth BLE (GATT) |
| `SOCKET_CLIENT_SERVICE` | `ESP3D_SOCKET_CLIENT_FEATURE` | Trasporto CNC tramite socket TCP |
| `WS_CLIENT_SERVICE` | `ESP3D_WS_CLIENT_SERVICE_FEATURE` | Trasporto CNC tramite WebSocket |
| `WEBUI_SERVER` | `ESP3D_WEBUI_SERVER_FEATURE` | Canale WebSocket WebUI integrato |
| `WS_SERVER_SERVICE` | `ESP3D_WS_SERVER_SERVICE_FEATURE` | Canale WebSocket per dati binari |
| `SSDP_SERVICE` | `ESP3D_SSDP_FEATURE` | Discovery SSDP / UPnP |
| `MDNS_FEATURE` | `ESP3D_MDNS_FEATURE` | mDNS / Bonjour |
| `AUTHENTICATION_FEATURE` | `ESP3D_AUTHENTICATION_FEATURE` | Autenticazione basata su sessione |
| `HTTPS_FEATURE` | `ESP3D_HTTPS_FEATURE` | TLS / HTTPS (richiede certificato + chiave) |
| `NOTIFICATIONS_FEATURE` | `ESP3D_NOTIFICATIONS_FEATURE` | Notifiche push |

### Matrice di compatibilità SKU

| Scenario | `SOCKET_CLIENT` | `WEBUI_SERVER` | `SSDP` | `WS_SERVER` |
|---|:---:|:---:|:---:|:---:|
| CNC seriale / USB + WiFi Remote (**predefinito**) | OFF | ✅ ON | ✅ ON | ✅ ON |
| Solo CNC WiFi (socket client) | ✅ ON | ❌ OFF | ❌ OFF | ❌ OFF |
| CNC Bluetooth | OFF | OFF | OFF | OFF |

> 🔴 `sanity_check.cmake` interrompe la build se rileva combinazioni non consentite.  
> Tabella completa di compatibilità: [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

### Budget di memoria

WiFi richiede circa **~200 KB di DRAM** a runtime, lasciando molto poco per il resto del sistema:

| Configurazione | Heap disponibile (circa) |
|---|---|
| WiFi attivo (STA + servizi) | ~75 KB |
| Bluetooth attivo | ~10 KB |
| WiFi + HTTP + WebSocket + mDNS | < 50 KB |

Verifica sempre `esp_get_minimum_free_heap_size()` nei log di avvio dopo aver abilitato nuovi servizi.  
Consulta [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per la guida completa alla frammentazione, in particolare la sottosezione *Serial CNC + WiFi remote — fragmentation playbook*.

---

## Documentazione correlata

| Documento | Descrizione |
|---|---|
| [Trasporti di comunicazione](Communication_Transports.md) | Trasporti seriale, seriale USB, BT Serial, BT BLE, socket, WebSocket |
| [Integrazione del firmware CNC](CNC_Firmware_Integration.md) | Servizio host GCode, controllo del flusso, parser specifici del firmware |
| [Piattaforma core e infrastruttura](Core_Platform_and_Infrastructure.md) | ESP3DValues, ESP3DSettings, ESP3DCommands |
| [Framework UI e schermate](UI_Framework_and_Screens.md) | UIManager, transizioni tra schermate, schermate di scansione WiFi/BT/server |
| [`docs/architecture/connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo di vita della connessione e sequenza di init condivisa tra i trasporti |
| [`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | Riferimento del protocollo binario WebSocket V1 |
| [`docs/architecture/authentication_lifecycle.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | Ciclo di vita dettagliato dell'autenticazione a sessione |
| [`docs/architecture/notifications_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md) | Architettura del servizio di notifiche |
| [`docs/architecture/socket_client.md`](socket_client.md) | Dettagli dell'implementazione del client socket TCP |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilità delle funzionalità, modello di utilizzo WiFi/BT/CNC, "ticket" di rete |
| [`docs/features/mdns.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md) | Servizi registrati tramite mDNS e riferimento al record TXT `_device-info._tcp` |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap, frammentazione, budget di RAM WiFi vs BT |
| [`docs/guides/https_tls_setup.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/https_tls_setup.md) | Configurazione del certificato TLS per HTTPS |
| [`docs/guides/tools.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Client di test WebSocket, bridge seriale, strumenti client BT |
