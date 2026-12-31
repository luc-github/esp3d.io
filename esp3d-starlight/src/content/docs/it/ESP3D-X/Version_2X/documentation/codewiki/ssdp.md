---
title: "Servizio SSDP — Riferimento ESP3D-X"
---

# Servizio SSDP — Riferimento ESP3D-X

Build guard: `ESP3D_SSDP_FEATURE`  
Opzione CMake: `SSDP_SERVICE` (predefinito **ON**)  
Istanza globale: `esp3d_ssdp_service`

---

## Panoramica

Il modulo SSDP (Simple Service Discovery Protocol) annuncia in broadcast la presenza del dispositivo sulla rete locale usando lo standard SSDP basato su UPnP tramite multicast UDP. Permette il rilevamento automatico da parte di Windows Network Explorer, dei client compatibili UPnP e di qualsiasi strumento che mette in ascolto l'indirizzo multicast SSDP (`239.255.255.250:1900`).

Il modulo è un wrapper leggero attorno al componente `SSDP_IDF` (una libreria SSDP nativa di FreeRTOS e compatibile con IDF). `ESP3Dssdp` configura la libreria a partire dalle impostazioni NVS e dalle macro di identità del firmware, quindi delega il loop multicast UDP a un task FreeRTOS `SSDP_IDF` autonomo. L'applicazione non deve eseguire alcun polling: `handle()` è un no-op.

SSDP integra [mDNS](mdns.md) come secondo servizio di annuncio sulla rete. Quando entrambi sono abilitati, SSDP si avvia **dopo** il completamento dell'inizializzazione di mDNS, con un ritardo di sfasamento configurabile, per distribuire i picchi di allocazione della RAM.

---

## Architettura

```mermaid
graph TD
    subgraph Network_Services["ESP3DNetworkServices (WiFi STA/AP)"]
        NS[ESP3DNetworkServices]
        MDNS[ESP3DmDNS]
        SSDP["ESP3Dssdp\nesp3d_ssdp_service"]
    end

    subgraph SSDP_IDF["Componente SSDP_IDF (libreria C)"]
        SI["ssdp_init / ssdp_start / ssdp_stop"]
        ST["ssdp_running_task\n(task FreeRTOS)"]
        SC[get_ssdp_schema_str]
    end

    subgraph Config_Sources["Sorgenti di configurazione"]
        NVS["ESP3DSettings\n(NVS - http_port, hostname)"]
        EFUSE["esp3d_hal::getEfuseMac()"]
        MACROS["Macro di personalizzazione\ncustomizations/ssdp/customizations.h"]
    end

    HTTP["esp3dHttpService\n(gestore di /description.xml)"]

    NS -->|"begin() rinviato"| SSDP
    MDNS -->|"il completamento rinvia SSDP"| NS
    SSDP -->|ssdp_init + ssdp_start| SI
    SI -->|xTaskCreate| ST
    SSDP -->|get_schema| SC
    SC -->|"stringa XML"| HTTP
    NVS -->|"port, friendly_name"| SSDP
    EFUSE -->|serial_number| SSDP
    MACROS -->|"campi model / manufacturer"| SSDP
    ST -->|"Multicast UDP\n239.255.255.250:1900"| NET(("Rete\nMulticast UDP"))
```

---

## Livelli dei componenti

| Livello | File | Linguaggio | Ruolo |
|---|---|---|---|
| Wrapper dell'applicazione | `main/modules/ssdp/esp3d_ssdp.h` / `.cpp` | C++ | Gestione del ciclo di vita, assemblaggio della configurazione |
| Libreria di protocollo | `components/SSDP_IDF/ssdp.c` / `include/ssdp.h` | C | Multicast UDP, NOTIFY, risposta M-SEARCH |
| Personalizzazione | `customizations/ssdp/customizations.h` | C (macro) | Sostituzione dell'identità della scheda/del prodotto |
| Orchestrazione della rete | `main/modules/network/esp3d_network_services.cpp` | C++ | Sequenziamento di avvio e arresto rinviati |

---

## Flusso di avvio

SSDP viene sempre avviato in modo **rinviato** per evitare contese nell'allocazione della RAM con altri servizi che si inizializzano prima (HTTP, autenticazione, mDNS).

```mermaid
sequenceDiagram
    participant NS   as ESP3DNetworkServices
    participant MDNS as ESP3DmDNS
    participant SSDP as ESP3Dssdp
    participant LIB  as "SSDP_IDF (ssdp.c)"
    participant TASK as ssdp_running_task

    NS->>NS: begin()
    NS->>NS: inizio autenticazione, HTTP, notifiche...

    alt mDNS abilitato (ESP3D_MDNS_FEATURE)
        NS->>NS: pianifica avvio differito di mDNS
        Note over NS: handle() viene invocato dopo<br/>ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS
        NS->>MDNS: begin()
        MDNS-->>NS: avviato correttamente
        NS->>NS: pianifica SSDP:<br/>+ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS
    else mDNS disabilitato
        NS->>NS: pianifica SSDP:<br/>+ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS
    end

    Note over NS: handle() viene eseguita quando scade il periodo
    NS->>SSDP: begin()
    SSDP->>LIB: ssdp_init()
    SSDP->>SSDP: costruisce ssdp_config_t<br/>(NVS + macro + MAC eFuse)
    SSDP->>LIB: ssdp_start(&config)
    LIB->>TASK: xTaskCreate(ssdp_running_task)
    TASK-->>NET: si iscrive al gruppo multicast 239.255.255.250
    TASK-->>NET: invia il NOTIFY iniziale
    SSDP-->>NS: _started = true

    loop A ogni intervallo (valore predefinito 1200 s)
        TASK-->>NET: NOTIFY (riannuncio periodico)
    end

    NET-->>TASK: M-SEARCH ricevuto
    TASK-->>NET: HTTP/1.1 200 OK (risposta unicast)
```

## Comportamento del task SSDP_IDF

Il `ssdp_running_task` viene eseguito come task FreeRTOS indipendente per l'intera durata del servizio SSDP. Esso:

1. Crea un socket multicast UDP e si iscrive al gruppo multicast SSDP (`239.255.255.250:1900`).
2. Entra in un ciclo `select()` con un timeout di 2 secondi.
3. Alla ricezione di un datagramma, chiama `onPacket()`:
   - Analizza le richieste `M-SEARCH` (rilevamento del dispositivo da parte dei client).
   - Risponde con una risposta unicast `HTTP/1.1 200 OK` contenente i campi di descrizione del dispositivo UPnP.
   - Rispetta l'intestazione `MX` applicando un ritardo casuale limitato a `mx_max_delay` (predefinito 10 000 ms).
4. Invia datagrammi `NOTIFY` periodici ogni `interval` secondi (predefinito 1 200 s = 20 minuti) per mantenere il dispositivo visibile nelle cache dei client.
5. In caso di errore del socket, chiude e riapre il socket automaticamente (ciclo di auto-riparazione).

---

## Campi di configurazione

La struct `ssdp_config_t` corrisponde direttamente ai campi di descrizione del dispositivo UPnP. `SDDP_DEFAULT_CONFIG()` imposta valori predefiniti sicuri; `ESP3Dssdp::begin()` sovrascrive i campi seguenti.

### Campi sovrascritti a runtime da `begin()`

| Campo | Origine | Esempio |
|---|---|---|
| `friendly_name` | `esp3dWifiClient.getHostName()` (hostname NVS) | `"pendant-001"` |
| `serial_number` | `esp3d_hal::getEfuseMac()` come stringa decimale | `"3927502938"` |
| `port` | impostazione NVS `esp3d_http_port` | `80` |
| `model_name` | macro `ESP3D_MODEL_NAME` **oppure** `TFT_TARGET` | `"pibot_pendant_v1_0"` |
| `model_number` | macro `ESP3D_MODEL_NUMBER` **oppure** `ESP3D_X_VERSION` | `"2.0.0.a14"` |
| `model_url` | macro `ESP3D_MODEL_URL` **oppure** `ESP3D_X_FW_URL` | URL del firmware su GitHub |
| `model_description` | macro `ESP3D_MODEL_DESCRIPTION` (facoltativa) | `"ESP32 CNC Pendant"` |
| `manufacturer_name` | macro `ESP3D_MANUFACTURER_NAME` | `"Espressif Systems"` |
| `manufacturer_url` | macro `ESP3D_MANUFACTURER_URL` | `"https://www.espressif.com"` |
| `device_type` | Fisso su `"rootdevice"` | `"rootdevice"` |

### Campi mantenuti ai valori predefiniti

| Campo | Valore predefinito | Note |
|---|---|---|
| `task_priority` | `tskIDLE_PRIORITY + 5` | Priorità del task FreeRTOS |
| `stack_size` | `4096` byte | Dimensione dello stack del task |
| `core_id` | `tskNO_AFFINITY` | Passa liberamente tra il Core 0 e il Core 1 |
| `ttl` | `2` | TTL IP per i pacchetti multicast |
| `interval` | `1200` s | Intervallo di riannuncio NOTIFY |
| `mx_max_delay` | `10000` ms | Ritardo casuale massimo della risposta M-SEARCH |
| `schema_url` | `"description.xml"` | Percorso URL servito dal servizio HTTP |
| `presentation_url` | `"/"` | URL dell'interfaccia del dispositivo |
| `server_name` | `"SSDPServer/1.0"` | Valore dell'intestazione HTTP Server |
| `uuid_root` / `uuid` | `NULL` | Generato automaticamente da SSDP_IDF a partire dal MAC |
| `services_description` | `NULL` | Elenco dei servizi UPnP (non utilizzato) |
| `icons_description` | `NULL` | Elenco delle icone UPnP (non utilizzato) |

---

## Personalizzazione dell'identità del dispositivo

Sovrascrivi le macro in `customizations/ssdp/customizations.h` per cambiare il modo in cui il dispositivo si identifica presso i client di rilevamento. Tutte le macro sono facoltative; quando non sono definite vengono utilizzate quelle di fallback.

```c
// #define ESP3D_MODEL_NAME        "My CNC Pendant"       // fallback: TFT_TARGET
// #define ESP3D_MODEL_NUMBER      "v2.0"                 // fallback: ESP3D_X_VERSION
// #define ESP3D_MODEL_URL         "https://example.com"  // fallback: ESP3D_X_FW_URL
// #define ESP3D_MODEL_DESCRIPTION "ESP32 Pendant"        // optional, Windows ignores it

#define ESP3D_MANUFACTURER_NAME  "Espressif Systems"   // already set in default customizations
#define ESP3D_MANUFACTURER_URL   "https://www.espressif.com"
```

Le personalizzazioni specifiche della scheda (ad es. per `pibot_pendant_v1_0`) si trovano nel `customizations/ssdp/customizations.h` della scheda.

---

## Schema XML

La libreria SSDP_IDF costruisce una stringa di descrizione XML del dispositivo (lo schema UPnP) a partire dai campi `ssdp_config_t` al momento di `ssdp_start()`. `ESP3Dssdp::get_schema()` espone questa stringa così che il servizio HTTP possa servirla su `/description.xml` quando un client di discovery richiede l'URL indicato nell'intestazione `LOCATION` della risposta SSDP.

```
ESP3Dssdp::get_schema()
  └── get_ssdp_schema_str()        ← C function from SSDP_IDF
        └── returns pre-built XML string stored in task config buffer
```

Il percorso URL (`"description.xml"`) è integrato nella risposta SSDP tramite il campo di configurazione `schema_url` e corrisponde al gestore registrato in `esp3dHttpService`.

---

## Integrazione della build

### Opzione CMake

Definita in `CMakeLists.txt`:

```cmake
OPTION(SSDP_SERVICE "SSDP service" ON)
```

### Definizione di compilazione

Impostata da `cmake/features.cmake` quando `WIFI_SERVICE` e `SSDP_SERVICE` sono entrambi su ON:

```cmake
if(WIFI_SERVICE)
    if(SSDP_SERVICE)
        add_compile_options(-DESP3D_SSDP_FEATURE=1)
    endif()
endif()
```

SSDP richiede che WiFi sia presente — la definizione è nidificata all'interno del blocco `WIFI_SERVICE` e **non** viene impostata quando WiFi è disabilitato.

### Esclusione reciproca con `SOCKET_CLIENT_SERVICE`

`cmake/sanity_check.cmake` impone un errore di compilazione grave se entrambi sono abilitati contemporaneamente:

```cmake
if(WIFI_SERVICE AND SOCKET_CLIENT_SERVICE)
    if(SSDP_SERVICE)
        message(FATAL_ERROR "SSDP_SERVICE cannot be enabled with SOCKET_CLIENT_SERVICE. ...")
    endif()
endif()
```

**Motivazione:** quando `SOCKET_CLIENT_SERVICE` è su ON, la STA WiFi è riservata esclusivamente alla connessione TCP in uscita verso il controller CNC (FluidNC / grblHAL su TCP). Eseguire simultaneamente il multicast SSDP crea contesa nello stack lwIP e aumenta il rischio legato all'heap libero minimo. Consulta [Network_&_Web_Services.md](Network_and_Web_Services.md) e la matrice delle risorse delle funzionalità (`docs/features/feature_resource_matrix.md`) §2.1 per l'analisi completa.

### Profili di compilazione predefiniti

| Profilo | `SOCKET_CLIENT_SERVICE` | `SSDP_SERVICE` |
|---|---|---|
| CNC seriale/USB + WiFi remoto (**predefinito**) | OFF | **ON** |
| CNC TCP WiFi (socket client) | ON | OFF (bloccato dal sanity check) |

---

## Flusso dei dati — sequenza di scoperta

```mermaid
sequenceDiagram
    participant Client as "UPnP Client\n(e.g. Windows Explorer)"
    participant MCAST  as "239.255.255.250:1900\n(multicast)"
    participant TASK   as ssdp_running_task
    participant HTTP   as esp3dHttpService

    Client->>MCAST: "M-SEARCH * HTTP/1.1\nST: ssdp:all  MX: 3"

    TASK->>TASK: riceve M-SEARCH sulla socket multicast
    TASK->>TASK: "ritardo casuale (0..MX s, max mx_max_delay)"
    TASK-->>Client: "HTTP/1.1 200 OK (unicast)\nUSN / ST / LOCATION: http://device-ip/description.xml"

    Client->>HTTP: "GET /description.xml HTTP/1.1"
    HTTP-->>Client: "200 OK\n(UPnP XML from get_ssdp_schema_str())"

    Note over TASK: 'Every interval (1200 s default):'
    TASK->>MCAST: "NOTIFY * HTTP/1.1 ssdp:alive (multicast)"
```

---

## Integrazione con i servizi di rete

`esp3d_ssdp_service` appartiene a ed è gestito da `ESP3DNetworkServices`. Il flusso di controllo rilevante in `esp3d_network_services.cpp`:

```
ESP3DNetworkServices::begin()
  ├─ ESP3D_MDNS_FEATURE ON  → defers mDNS; after mDNS done, defers SSDP by ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS
  └─ ESP3D_MDNS_FEATURE OFF → defers SSDP by ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS

ESP3DNetworkServices::handle()   ← called every 10 ms from networkTask
  └─ _ssdp_defer_pending && millis() >= deadline → esp3d_ssdp_service.begin()

ESP3DNetworkServices::end()
  └─ _ssdp_defer_pending = false        ← cancels any pending deferred start
     esp3d_ssdp_service.end()           ← stops running service if started
```

Il meccanismo di defer previene i picchi di allocazione della RAM. Auth, HTTP, mDNS e SSDP allocano ciascuno gli stack dei task e i buffer dell'heap. Distribuire nel tempo l'avvio di ciascuno consente all'allocatore di soddisfare ogni richiesta da un heap meno frammentato. Consulta `docs/guides/esp32_memory_constraints.md` per il modello generale di frammentazione.

---

## API della classe `ESP3Dssdp`

Dichiarata in `main/modules/ssdp/esp3d_ssdp.h`.

| Metodo | Descrizione |
|---|---|
| `bool begin()` | Inizializza SSDP_IDF, assembla `ssdp_config_t`, avvia il task multicast. Restituisce `true` in caso di successo. Chiama prima `end()` se è già stato avviato. |
| `void handle()` | **Nessuna operazione.** Il task SSDP_IDF è autonomo; non è richiesto alcun polling a livello applicativo. |
| `void end()` | Chiama `ssdp_stop()`, imposta `_started = false`. Chiamato dal distruttore e da `ESP3DNetworkServices::end()`. |
| `const char* get_schema()` | Restituisce la stringa dello schema XML UPnP precompilata generata da SSDP_IDF. Usata dal servizio HTTP per rispondere a `GET /description.xml`. |
| `bool started()` | Restituisce `_started`. Accessor inline. |

## Documentazione correlata

| Documento | Rilevanza |
|---|---|
| [mdns.md](mdns.md) | Servizio di scoperta parallelo; SSDP si avvia dopo mDNS quando entrambi sono abilitati |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) | Panoramica del modulo principale; orchestrazione dei servizi di rete |
| [network.md](network.md) | `ESP3DNetwork` — ciclo di vita del WiFi che deve essere attivo prima che SSDP si avvii |
| [wifi.md](wifi.md) | Livello driver WiFi STA/AP; fornisce l'interfaccia di rete utilizzata da SSDP |

---

## File

| File | Ruolo |
|---|---|
| `main/modules/ssdp/esp3d_ssdp.h` | Dichiarazione della classe `ESP3Dssdp`; `esp3d_ssdp_service` globale |
| `main/modules/ssdp/esp3d_ssdp.cpp` | Implementazione di `begin()` / `end()` / `get_schema()` |
| `customizations/ssdp/customizations.h` | Macro facoltative per l'identità del prodotto (`ESP3D_MODEL_NAME`, ecc.) |
| `components/SSDP_IDF/include/ssdp.h` | `ssdp_config_t`, `SDDP_DEFAULT_CONFIG()`, dichiarazioni dell'API C |
| `components/SSDP_IDF/ssdp.c` | `ssdp_running_task`, socket multicast, logica NOTIFY / M-SEARCH |
| `main/modules/network/esp3d_network_services.cpp` | Sequenza di avvio / arresto rinviato |
| `cmake/features.cmake` | Definizione di compilazione `ESP3D_SSDP_FEATURE` |
| `cmake/sanity_check.cmake` | Controllo di esclusione reciproca con `SOCKET_CLIENT_SERVICE` |
