---
title: "SSDP Service"
---

# SSDP Service

Il modulo SSDP Service fornisce un'implementazione completa e autonoma del **Simple Service Discovery Protocol (SSDP)** per ESP-IDF. SSDP è il livello di discovery dello stack di protocolli UPnP. Permette alla pulsantiera di annunciarsi sulla rete locale in modo che gli strumenti host, i browser e i pannelli di controllo possano scoprire automaticamente l'endpoint HTTP del dispositivo senza richiedere l'inserimento manuale dell'indirizzo IP.

Il modulo è strutturato in due livelli:

- **`components/SSDP_IDF/`** — Un componente ESP-IDF portabile in puro C che implementa il protocollo di rete SSDP usando socket lwIP, task FreeRTOS e semafori.
- **`main/modules/ssdp/esp3d_ssdp.h`** (`ESP3Dssdp`) — Un wrapper C++ leggero che integra il componente nel ciclo di vita dei servizi dell'applicazione, leggendo l'identità del dispositivo da ESP3DSettings e coordinando l'avvio tramite `ESP3DNetworkServices`.

> **Vincolo di build:** `SSDP_SERVICE` è abilitata per impostazione predefinita per la configurazione remota CNC seriale/USB + WiFi. È **mutuamente esclusiva** con `SOCKET_CLIENT_SERVICE` — vedi `cmake/sanity_check.cmake`. Non abilitarle entrambe. Consulta [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) prima di modificare la politica di trasporto.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph Application["Livello applicazione"]
        NS["ESP3DNetworkServices\n(esp3d_network_services.h)"]
        SSDP_CPP["ESP3Dssdp\n(esp3d_ssdp.h)"]
    end

    subgraph Component["Componente SSDP_IDF (C)"]
        API["API pubblica\nssdp_init / ssdp_start / ssdp_stop\nget_ssdp_schema_str"]
        TASK["ssdp_running_task\n(Task FreeRTOS)"]
        CFG["ssdp_task_config_t\n(Stato interno di runtime)"]
        SOCK["Socket multicast IPv4 UDP\n239.255.255.250:1900"]
        SEM["Semaphore\nssdp_send / ssdp_on_packet"]
    end

    subgraph Network["Livello di rete"]
        NETIF["esp_netif (lwIP)\nWIFI_STA / WIFI_AP / ETH"]
    end

    subgraph Callers["Chiamatori esterni"]
        HTTP["Servizio HTTP\n(esp3d_http_service)"]
        BROWSER["Client UPnP\n(Browser / strumento host)"]
    end

    NS -->|"deferred begin()"| SSDP_CPP
    SSDP_CPP -->|"ssdp_init() + ssdp_start()"| API
    API --> TASK
    API --> CFG
    TASK --> SOCK
    TASK --> SEM
    SOCK <-->|"UDP Multicast"| NETIF
    NETIF <-.->|"M-SEARCH / NOTIFY"| BROWSER
    HTTP -->|"GET /description.xml"| BROWSER
    SSDP_CPP -->|"get_schema()"| HTTP
```

---

## Struttura dei componenti

```mermaid
graph LR
    subgraph Header["ssdp.h (Interfaccia pubblica)"]
        CONFIG["ssdp_config_t"]
        DEFAULT["SDDP_DEFAULT_CONFIG()"]
        FN1["ssdp_init()"]
        FN2["ssdp_start()"]
        FN3["ssdp_stop()"]
        FN4["get_ssdp_schema_str()"]
    end

    subgraph Impl["ssdp.c (Implementazione)"]
        RTCFG["ssdp_task_config_t\n(struttura runtime interna)"]
        RTASK["ssdp_running_task()"]
        ONPKT["onPacket()"]
        SEND["ssdp_send()"]
        UUID["ssdp_set_UUID()"]
        IP["ssdp_get_LocalIP()"]
    end

    FN1 --> SEM_INIT["Creare semafori binari"]
    FN2 --> RTCFG
    FN2 --> RTASK
    FN3 --> BYEBYE["Inviare BYEBYE\n+ liberare tutta la memoria heap"]
    FN4 --> SCHEMA_BUILD["Creare XML su richiesta\ntramite sprintf nel buffer calloc"]

    RTASK --> ONPKT
    RTASK --> SEND
    ONPKT --> SEND
    FN2 --> UUID
    UUID --> IP
```

---

## Progetto a due livelli

| Livello | File | Linguaggio | Ruolo |
|---|---|---|---|
| **Wrapper applicativo** | `main/modules/ssdp/esp3d_ssdp.h` | C++ | Legge le impostazioni, si integra con `ESP3DNetworkServices`, gestisce l'avvio differito |
| **Componente di protocollo** | `components/SSDP_IDF/ssdp.c/.h` | C | Implementa il protocollo wire SSDP, possiede il task FreeRTOS e il socket |

Il wrapper chiama `ssdp_init()` una volta durante l'avvio del firmware e `ssdp_start()` quando la rete è pronta, passando un `ssdp_config_t` compilato. Dal punto di vista del wrapper il componente è privo di stato: tutto lo stato di runtime risiede nell'allocazione heap interna `ssdp_task_config_t`, che viene completamente liberata da `ssdp_stop()`.

---

## Riferimento della configurazione — `ssdp_config_t`

Definito in `components/SSDP_IDF/include/ssdp.h`. Tutti i campi stringa vengono **copiati** in buffer heap interni durante `ssdp_start()`, così che le stringhe di proprietà del chiamante possano essere liberate subito dopo il ritorno della chiamata.

### Parametri del task

| Campo | Tipo | Predefinito | Descrizione |
|---|---|---|---|
| `task_priority` | `unsigned` | `tskIDLE_PRIORITY + 5` | Priorità del task FreeRTOS |
| `stack_size` | `size_t` | `4096` | Dimensione dello stack in byte per il task SSDP |
| `core_id` | `BaseType_t` | `tskNO_AFFINITY` | Affinità al core CPU (`0`, `1` o `tskNO_AFFINITY`) |

### Parametri del protocollo

| Campo | Tipo | Predefinito | Descrizione |
|---|---|---|---|
| `ttl` | `uint8_t` | `2` | TTL multicast UDP (hop) |
| `port` | `uint16_t` | `80` | Porta HTTP pubblicizzata nell'intestazione SSDP LOCATION |
| `interval` | `uint32_t` | `1200` | Intervallo NOTIFY periodico in secondi |
| `mx_max_delay` | `uint16_t` | `10000` | Ritardo massimo della risposta MX in millisecondi |

### Identità del dispositivo

| Campo | Tipo | Lunghezza massima | Descrizione |
|---|---|---|---|
| `uuid_root` | `const char*` | 27 caratteri | Prefisso radice per l'UUID derivato dal MAC (deve corrispondere esattamente alla lunghezza di `SSDP_UUID_ROOT`) |
| `uuid` | `const char*` | 36 caratteri | Sostituzione completa dell'UUID; se impostato, `uuid_root` viene ignorato |
| `device_type` | `const char*` | 64 caratteri | Tipo di dispositivo UPnP (ad es. `"Basic"`) |
| `friendly_name` | `const char*` | 64 caratteri | Nome del dispositivo leggibile dall'utente, mostrato nei risultati della scoperta |
| `serial_number` | `const char*` | 32 caratteri | Numero di serie del dispositivo |

### URL

| Campo | Tipo | Lunghezza massima | Descrizione |
|---|---|---|---|
| `schema_url` | `const char*` | 64 caratteri | Percorso dello schema XML UPnP (ad es. `"description.xml"`) |
| `presentation_url` | `const char*` | 128 caratteri | URL della pagina iniziale nel browser |
| `manufacturer_url` | `const char*` | 128 caratteri | Sito web del produttore |
| `model_url` | `const char*` | 128 caratteri | URL delle informazioni sul modello |

### Dettagli del dispositivo

| Campo | Tipo | Lunghezza massima | Descrizione |
|---|---|---|---|
| `manufacturer_name` | `const char*` | 64 caratteri | Nome visualizzato del produttore |
| `model_name` | `const char*` | 64 caratteri | Nome del modello |
| `model_number` | `const char*` | 32 caratteri | Numero del modello / versione del firmware |
| `model_description` | `const char*` | 64 caratteri | Descrizione breve del dispositivo |
| `server_name` | `const char*` | 64 caratteri | Stringa dell'intestazione SERVER (ad es. `"SSDPServer/1.0"`) |
| `services_description` | `const char*` | 256 caratteri | Contenuto XML grezzo di `<serviceList>` |
| `icons_description` | `const char*` | 256 caratteri | Contenuto XML grezzo di `<iconList>` |

**Macro della configurazione predefinita:**

```c
ssdp_config_t cfg = SDDP_DEFAULT_CONFIG();
// Override as needed:
cfg.port          = 80;
cfg.friendly_name = "Pibot Pendant";
cfg.model_name    = "PibotCNC";
ssdp_start(&cfg);
```

---

## Ciclo di vita e flusso dei processi

```mermaid
sequenceDiagram
    participant NET as ESP3DNetworkServices
    participant CPP as ESP3Dssdp
    participant API as ssdp_init / ssdp_start / ssdp_stop
    participant TASK as ssdp_running_task
    participant SOCK as Socket multicast

    NET->>CPP: begin() [rinviato dopo che la rete è pronta]
    CPP->>API: ssdp_init()
    note over API: Creates two binary semaphores:\nssdp_send + ssdp_on_packet
    API-->>CPP: ESP_OK
    CPP->>API: ssdp_start(&config)
    note over API: Allocates ssdp_task_config_t\nCopies all string fields\nGenerates UUID from MAC
    API->>TASK: xTaskCreatePinnedToCore()
    TASK->>SOCK: create_multicast_ipv4_socket()\nbind(:1900), IP_ADD_MEMBERSHIP
    note over TASK: ciclo select(), timeout di 2 s

    loop Ogni secondi di intervallo
        TASK->>SOCK: ssdp_send(NOTIFY)
        SOCK-->>TASK: SSDP NOTIFY inviato a 239.255.255.250:1900
    end

    note over NET: All'arresto della rete
    NET->>CPP: end()
    CPP->>API: ssdp_stop()
    API->>SOCK: ssdp_send(BYEBYE)
    API->>TASK: ssdp_running = false
    note over TASK: Il ciclo termina -> vTaskDelete(NULL)
    API->>SOCK: shutdown + chiusura del socket
    note over API: Libera ssdp_task_config_t\ne tutti i buffer di stringhe
```

---

## Architettura interna dei task

> a14: il ritardo del ritentativo del socket è `vTaskDelay(pdMS_TO_TICKS(10))` (un tick). Il precedente `vTaskDelay(5 / portTICK_PERIOD_MS)` corrispondeva a 0 tick a `FREERTOS_HZ=100`, una pura cessione del controllo, quindi il ciclo di ritentativo lavorava a vuoto.

`ssdp_running_task` è il cuore del componente. Esegue un **ciclo socket basato su select** con un timeout di 2 secondi, gestendo sia i pacchetti di scoperta in ingresso sia le notifiche periodiche in uscita. Se il socket fallisce (ad es. rete non disponibile), il ciclo lo chiude e riprova a creare il socket da zero.

```mermaid
flowchart TD
    START([ssdp_running_task viene avviato])
    CREATE["create_multicast_ipv4_socket()\nPF_INET / SOCK_DGRAM\nbind :1900\nIP_MULTICAST_TTL\nIP_ADD_MEMBERSHIP"]
    FAIL_CHECK{socket < 0?}
    DELAY5[vTaskDelay 10 ms]
    SELECT["select()\ntimeout 2 s"]
    RECV_CHECK{dati pronti?}
    RECV["recvfrom()\nbuffer fino a 1401 byte"]
    ONPKT["onPacket()\nparsing della macchina a stati + risposta"]
    NOTIFY_CHECK{"notify_time\nscaduto?"}
    SEND_NOTIFY["ssdp_send(NOTIFY)\nal gruppo multicast"]
    ERR_CHECK{errore select?}
    RESTART["shutdown + chiusura del socket\nriavvio del ciclo esterno"]
    STOP_CHECK{ssdp_running\n== false?}
    DELETE([vTaskDelete NULL])

    START --> CREATE
    CREATE --> FAIL_CHECK
    FAIL_CHECK -->|sì| DELAY5 --> CREATE
    FAIL_CHECK -->|no| SELECT
    SELECT --> RECV_CHECK
    RECV_CHECK -->|sì| RECV --> ONPKT --> NOTIFY_CHECK
    RECV_CHECK -->|no| NOTIFY_CHECK
    NOTIFY_CHECK -->|sì| SEND_NOTIFY --> ERR_CHECK
    NOTIFY_CHECK -->|no| ERR_CHECK
    ERR_CHECK -->|errore| RESTART --> STOP_CHECK
    ERR_CHECK -->|ok| SELECT
    STOP_CHECK -->|true| DELETE
    STOP_CHECK -->|false| CREATE
```

### Protezione dei semafori

Due semafori binari impediscono operazioni di invio concorrenti o elaborazione concorrente dei pacchetti:

| Semaforo | Protegge | Mantenuto durante |
|---|---|---|
| `ssdp_send_xSemaphore` | `ssdp_send()` | L'intera costruzione del datagramma + `sendto()` |
| `ssdp_on_packet_xSemaphore` | `onPacket()` | Analisi completa di M-SEARCH + invio della risposta |

Entrambi vengono acquisiti con un timeout di 10 tick. Il mancato acquire viene registrato come errore e l'operazione viene silenziosamente saltata per quel ciclo.

---

## Flusso dei messaggi SSDP

### Scoperta M-SEARCH (in ingresso)

Quando un client UPnP invia un datagramma M-SEARCH a `239.255.255.250:1900`, `onPacket()` lo analizza tramite una macchina a stati carattere per carattere (`METHOD -> URI -> PROTO -> KEY -> VALUE`) e invia una risposta unicast HTTP/1.1 all'host richiedente.

```mermaid
sequenceDiagram
    participant CLIENT as Client UPnP
    participant SOCK as Socket multicast :1900
    participant PARSER as macchina a stati onPacket()
    participant SEND as ssdp_send()

    CLIENT->>SOCK: M-SEARCH * HTTP/1.1\nHOST: 239.255.255.250:1900\nMAN: "ssdp:discover"\nST: ssdp:all\nMX: 3

    SOCK->>PARSER: datagramma grezzo + indirizzo/porta remoti

    alt ST = "ssdp:all" oppure "upnp:rootdevice"
        PARSER->>PARSER: stmatch=true, usn_suffix="::upnp:rootdevice"
    else ST corrisponde a device_type configurato
        PARSER->>PARSER: stmatch=true, usn_suffix="::<device_type>"
    else nessuna corrispondenza
        PARSER->>PARSER: state=ABORT, scarta il pacchetto
    end

    PARSER->>SEND: ssdp_send(sock, NONE, remote_addr, remote_port)
    SEND->>CLIENT: HTTP/1.1 200 OK\nEXT:\nCACHE-CONTROL: max-age=1200\nSERVER: <server_name> UPNP/1.1 <model>/<version>\nUSN: uuid:<uuid>::upnp:rootdevice\nST: upnp:rootdevice\nLOCATION: http://<ip>:<port>/description.xml
```

### NOTIFY periodico (in uscita)

Ogni `interval` secondi il task invia un annuncio `ssdp:alive` non richiesto al gruppo multicast SSDP, consentendo a tutti i client UPnP della sottorete di aggiornare la loro tabella dei dispositivi senza polling.

```mermaid
sequenceDiagram
    participant TASK as ssdp_running_task
    participant SEND as ssdp_send(NOTIFY)
    participant MCAST as 239.255.255.250:1900

    note over TASK: notify_time scaduto (intervallo di secondi trascorso)
    TASK->>SEND: ssdp_send(sock, NOTIFY, 0, 0)
    note over SEND: Imposta respond_type = 'upnp:rootdevice'\nusn_suffix = '::upnp:rootdevice'
    SEND->>MCAST: NOTIFY * HTTP/1.1\nHOST: 239.255.255.250:1900\nNTS: ssdp:alive\nCACHE-CONTROL: max-age=1200\nSERVER: ...\nUSN: uuid:<uuid>::upnp:rootdevice\nNT: upnp:rootdevice\nLOCATION: http://<ip>:<port>/description.xml
```

### BYEBYE (Arresto)

Inviato una volta durante `ssdp_stop()` per segnalare la rimozione dalla rete prima che il socket venga chiuso. Questo consente ai client UPnP di rimuovere immediatamente il dispositivo dai propri elenchi, invece di attendere la scadenza della cache.

```mermaid
sequenceDiagram
    participant APP as ssdp_stop()
    participant SEND as ssdp_send(BYEBYE)
    participant MCAST as 239.255.255.250:1900

    APP->>SEND: ssdp_send(sock, BYEBYE, 0, 0)
    SEND->>MCAST: NOTIFY * HTTP/1.1\nHOST: 239.255.255.250:1900\nNTS: ssdp:byebye\nUSN: uuid:<uuid>::upnp:rootdevice\nNT: upnp:rootdevice
    APP->>APP: ssdp_running = false\nvTaskDelay(100 ms)\nlibera tutti i buffer
```

---

## Generazione dell'UUID

L'UUID del dispositivo viene derivato in modo deterministico dall'indirizzo MAC cablato dell'ESP32. `ssdp_set_UUID()` legge il MAC tramite `esp_efuse_mac_get_default()` e aggiunge i tre byte inferiori (indici 2, 1, 0) come cifre esadecimali a un prefisso radice configurabile.

```
Default root:  "38323636-4558-4dda-9188-cda0e6"
MAC bytes 2-0:  XX  YY  ZZ
Result UUID:   "38323636-4558-4dda-9188-cda0e6XXYYZZ"
```

Ciò garantisce che ogni dispositivo fisico abbia un UUID univoco e stabile senza richiedere l'archiviazione NVS. Priorità di selezione dell'UUID:

1. `configuration->uuid` impostato (esattamente 36 caratteri) — usato così com'è.
2. `configuration->uuid_root` impostato (esattamente 27 caratteri) — combinato con il suffisso del MAC.
3. Nessuno dei due impostato — prefisso predefinito `SSDP_UUID_ROOT` + suffisso del MAC.

---

## Schema XML UPnP

`get_ssdp_schema_str()` costruisce dinamicamente l'XML della descrizione del dispositivo UPnP che i client HTTP recuperano dall'URL LOCATION (tipicamente `GET /description.xml`). L'XML segue lo schema del dispositivo UPnP 1.1:

```xml
<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <URLBase>http://<ip>:<port>/</URLBase>
  <device>
    <deviceType>urn:schemas-upnp-org:device:<device_type>:1</deviceType>
    <friendlyName>...</friendlyName>
    <presentationURL>...</presentationURL>
    <serialNumber>...</serialNumber>
    <modelName>...</modelName>
    <modelDescription>...</modelDescription>
    <modelNumber>...</modelNumber>
    <modelURL>...</modelURL>
    <manufacturer>...</manufacturer>
    <manufacturerURL>...</manufacturerURL>
    <UDN>uuid:...</UDN>
    <serviceList>...</serviceList>
    <iconList>...</iconList>
  </device>
</root>
```

> **Nota sulla memoria:** Il buffer dello schema viene allocato ex novo a ogni chiamata e l'allocazione precedente viene prima liberata. Chi chiama **non** deve liberare il puntatore restituito e non deve conservarlo in cache tra le chiamate. Verificare l'heap disponibile prima della chiamata in condizioni di scarsa memoria.

---

## Integrazione con i servizi di rete

`ESP3DNetworkServices` possiede tutti i servizi di discovery (mDNS e SSDP) e ne gestisce l'avvio differito. Entrambi vengono contrassegnati come in attesa in `begin()` e avviati realmente solo quando l'interfaccia di rete risulta pronta.

```mermaid
flowchart LR
    subgraph begin["ESP3DNetworkServices::begin()"]
        MDNS_D["_mdns_defer_pending = true"]
        SSDP_D["_ssdp_defer_pending = true"]
    end

    subgraph handle["ESP3DNetworkServices::handle()\ncalled from networkTask"]
        MDNS_CHECK{"mDNS deadline\nreached?"}
        SSDP_CHECK{"SSDP deadline\nreached?"}
        MDNS_START["ESP3DmDNS::begin()"]
        SSDP_START["ESP3Dssdp::begin()\nssdp_init() + ssdp_start()"]
    end

    MDNS_D --> MDNS_CHECK
    SSDP_D --> SSDP_CHECK
    MDNS_CHECK -->|sì| MDNS_START
    SSDP_CHECK -->|sì| SSDP_START
```

Consulta [mdns.md](mdns.md) per il servizio mDNS companion che opera insieme a SSDP. Per il ciclo di vita completo della rete, vedi [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

---

## Vincoli di build

| Condizione | Stato SSDP | Note |
|---|---|---|
| `SOCKET_CLIENT_SERVICE=OFF` (predefinito) | **Abilitato** | CNC seriale/USB + configurazione remota WiFi |
| `SOCKET_CLIENT_SERVICE=ON` | **Vietato** | `sanity_check.cmake` blocca questa combinazione |
| Modalità Bluetooth attiva | **N/A** | Stack WiFi assente; SSDP non viene compilato né avviato |

Quando `SOCKET_CLIENT_SERVICE` è ON, lo stack WiFi è interamente dedicato al link CNC TCP. Eseguire il multicast SSDP sulla stessa interfaccia aumenta il rischio di frammentazione e può causare errori `EAGAIN` sullo stack lwIP. Vedi [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per il playbook sulla frammentazione e [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) per la matrice completa di compatibilità delle funzionalità.

---

## Considerazioni sulla memoria

Il componente SSDP esegue più allocazioni `calloc()` durante `ssdp_start()` — una per ogni campo stringa in `ssdp_config_t` più un buffer di ricezione UDP di 1401 byte. Tutte vengono liberate da `ssdp_stop()`.

| Allocazione | Dimensione approssimativa |
|---|---|
| struct `ssdp_task_config_t` | ~200 byte |
| Buffer di ricezione del datagramma UDP | 1401 byte |
| Buffer UUID | 37 byte |
| Tutti i campi stringa combinati (tipico) | ~600 byte |
| Stack del task FreeRTOS | 4096 byte (configurabile tramite `stack_size`) |
| Buffer dello schema (su richiesta, per chiamata) | ~500–800 byte |
| Buffer del datagramma per l'invio | Dinamico; liberato immediatamente dopo `sendto()` |

**Regole principali:**

- Se un'allocazione fallisce all'interno di `ssdp_start()`, `err_start` diventa `ESP_ERR_NO_MEM` e la funzione termina — ma **le allocazioni parziali non vengono liberate** da `ssdp_start()` stessa. Chiama sempre `ssdp_stop()` dopo un `ssdp_start()` fallito per rilasciare lo stato parziale.
- Il buffer dello schema viene liberato e riallocato a ogni chiamata di `get_ssdp_schema_str()`. Non conservare il puntatore restituito in cache tra le chiamate.

---

## Riepilogo dell'API

### API C di basso livello (`components/SSDP_IDF/`)

| Funzione | Restituisce | Descrizione |
|---|---|---|
| `ssdp_init()` | `esp_err_t` | Crea i due semafori binari. Da chiamare una volta prima di `ssdp_start()`. Restituisce `ESP_ERR_NO_MEM` se l'allocazione non riesce. |
| `ssdp_start(config)` | `esp_err_t` | Valida e copia tutti i campi della configurazione, alloca lo stato runtime e avvia il task FreeRTOS. Restituisce `ESP_ERR_INVALID_STATE` se è già in esecuzione o non inizializzato. |
| `ssdp_stop()` | `esp_err_t` | Invia BYEBYE, segnala al loop del task di uscire, chiude il socket e libera tutta la memoria allocata. Sicuro da chiamare dopo un `ssdp_start()` parzialmente fallito. |
| `get_ssdp_schema_str()` | `const char*` | Restituisce la descrizione XML UPnP costruita dinamicamente. Restituisce `NULL` se SSDP non è avviato o se l'allocazione non riesce. Chi chiama non deve liberare il puntatore. |

### Wrapper C++ a livello applicativo (`ESP3Dssdp`)

| Metodo | Descrizione |
|---|---|
| `begin()` | Chiama `ssdp_init()` + `ssdp_start()` con impostazioni provenienti da ESP3DSettings |
| `handle()` | Nessuna operazione — il protocollo è interamente gestito dal task FreeRTOS interno |
| `end()` | Chiama `ssdp_stop()` |
| `get_schema()` | Delega a `get_ssdp_schema_str()` |
| `started()` | Restituisce il flag `_started` |

---

## Documentazione correlata

| Documento | Relazione |
|---|---|
| [mdns.md](mdns.md) | Servizio di discovery peer gestito insieme a SSDP da `ESP3DNetworkServices` |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo di vita della rete che condiziona l'avvio di SSDP |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Matrice di compatibilità delle funzionalità; modello di utilizzo WiFi/CNC e design dei "ticket" di rete |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matrice hardware / connettività / servizi × SKU |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Playbook sulla frammentazione dell'heap; sezione sulla frammentazione di CNC seriale + WiFi remoto |
