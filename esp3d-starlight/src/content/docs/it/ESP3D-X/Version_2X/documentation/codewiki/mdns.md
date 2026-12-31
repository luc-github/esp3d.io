---
title: "Modulo mDNS — ESP3D-X"
---

# Modulo mDNS — ESP3D-X

Il modulo mDNS (`ESP3DmDNS`) rende la pulsantiera visibile agli altri dispositivi della rete locale senza alcuna configurazione manuale dell'indirizzo IP. Dopo la connessione WiFi, registra il dispositivo con il suo hostname (ad es. `pendant.local`) e pubblicizza tutti i servizi attivi — HTTP, WebSocket, WebDAV, socket server — come record di servizio mDNS standard. Espone inoltre un ricco record `_device-info._tcp` che codifica i metadati del dispositivo derivati dalla compilazione e da NVS, utili per gli strumenti di discovery e per le integrazioni. Il modulo fornisce anche un'API di scansione, così che il firmware stesso possa individuare altri dispositivi ESP3D sulla rete.

**Build guard:** `ESP3D_MDNS_FEATURE`

---

## Panoramica dell'architettura

```mermaid
graph TD
    NW[ESP3DNetwork<br/>network.h] -->|"begin()"| NS[ESP3DNetworkServices<br/>network_services.cpp]
    NS -->|"begin() posticipato"| MDNS[ESP3DmDNS<br/>esp3d_mdns.cpp]
    NS -->|"begin() posticipato - dopo mDNS"| SSDP[ESP3Dssdp<br/>ssdp.h]

    MDNS -->|"mdns_init() / mdns_hostname_set()"| IDF_MDNS[componente mdns di ESP-IDF]
    MDNS -->|"registerAnnouncedServices()"| SVC_ESP3D["_esp3d._tcp"]
    MDNS -->|"registerDeviceInfoService()"| SVC_DEV["_device-info._tcp"]
    MDNS -->|"condizionale"| SVC_HTTP["_http._tcp / _https._tcp"]
    MDNS -->|"condizionale"| SVC_WS["_ws._tcp"]
    MDNS -->|"condizionale"| SVC_WD["_webdav._tcp"]
    MDNS -->|"condizionale"| SVC_TEL["_telnet._tcp"]

    CMD[Comandi ESP<br/>ESP120/121/130/131/160/190/401] -->|"refreshAnnouncements()"| MDNS

    SCAN["servicesScan() / getRecord()"] -->|"mdns_query_ptr()"| IDF_MDNS

    style MDNS fill:#1e6ba8,color:#fff
    style IDF_MDNS fill:#444,color:#fff
```

---

## Dipendenze dei moduli

```mermaid
graph LR
    subgraph mdns_module [modulo mdns]
        H("esp3d_mdns.h")
        CPP("esp3d_mdns.cpp")
    end

    CPP --> SETTINGS("esp3d_settings.h<br/>lettura NVS all'avvio")
    CPP --> NETWORK("network/esp3d_network.h<br/>getBTMac")
    CPP --> FLASH("filesystem/esp3d_flash.h<br/>flashFs - nome e dimensione del FS")
    CPP --> TARGET("esp3d_target.h<br/>ESP3D_TARGET_NAME")
    CPP --> VERSION("esp3d_version.h<br/>ESP3D_X_VERSION")
    CPP --> CUSTOM("customizations/mdns/customizations.h<br/>macro TXT personalizzate")
    CPP --> IDF_MDNS("ESP-IDF mdns.h")
    CPP --> IDF_FLASH("esp_flash.h<br/>dimensione della memoria flash")
    CPP --> IDF_PSRAM("esp_psram.h<br/>CONFIG_SPIRAM")

    CPP -.->|facoltativo| WS_SVC("websocket_server/esp3d_ws_service.h<br/>URI WS e sottoprocollo")
    CPP -.->|facoltativo| WD_SVC("webdav/esp3d_webdav_service.h<br/>Percorso root WebDAV")
    CPP -.->|facoltativo| NOTIF("notifications/esp3d_notifications_service.h<br/>Tipo di notifica")
    CPP -.->|facoltativo| CAMERA("camera/camera.h")
    CPP -.->|facoltativo| SENSOR("sensors/esp3d_sensor.h")
    CPP -.->|facoltativo| SD_CFG("filesystem/esp3d_sd_config.h<br/>Tipo di interfaccia SD")

    style mdns_module fill:#1e6ba8,color:#fff
```

---

## Ciclo di vita e sequenza di avvio

mDNS **non viene avviato immediatamente** durante `ESP3DNetworkServices::begin()`. L'avvio è rinviato di `ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS` millisecondi per consentire a lwIP e allo stack di rete di stabilizzarsi dopo l'associazione WiFi. Il ciclo `handle()` esegue il `begin()` effettivo una volta superata la scadenza.

SSDP (vedi [ssdp.md](ssdp.md)) si avvia ulteriori `ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS` millisecondi dopo il completamento di mDNS, sequenziando i due protocolli di annuncio per evitare una pressione simultanea sull'heap.

```mermaid
sequenceDiagram
    participant NT as networkTask
    participant NS as ESP3DNetworkServices
    participant MDNS as ESP3DmDNS
    participant IDF as ESP-IDF mdns

    NT->>NS: begin()
    NS->>NS: avvia autenticazione / ora / HTTP / notifiche
    NS->>NS: imposta _mdns_defer_pending = true<br/>deadline = now + ANNOUNCE_DEFER_MS
    NS-->>NT: return (servizi avviati)

    loop handle() polling a ~10 ms
        NT->>NS: handle()
        alt scadenza raggiunta
            NS->>MDNS: begin()
            MDNS->>IDF: mdns_init()
            MDNS->>IDF: mdns_hostname_set(hostname)
            MDNS->>IDF: mdns_instance_name_set(hostname)
            MDNS->>MDNS: registerAnnouncedServices()
            MDNS-->>NS: true
            NS->>NS: pianifica rinvio SSDP
        end
    end

    Note over NS,MDNS: Alla modifica delle impostazioni di rete (comandi ESP)
    NT->>MDNS: refreshAnnouncements()
    MDNS->>IDF: mdns_service_remove_all()
    MDNS->>MDNS: registerAnnouncedServices()

    Note over NS,MDNS: All'arresto della rete
    NT->>NS: end()
    NS->>MDNS: end()
    MDNS->>IDF: mdns_service_remove_all()
    MDNS->>IDF: mdns_free()
```

---

## API della classe

```mermaid
classDiagram
    class ESP3DmDNS {
        -bool _started
        -mdns_result_t* _scanResults
        -mdns_result_t* _currentresult
        -uint16_t _count

        +begin() bool
        +handle() void
        +end() void
        +refreshAnnouncements() void
        +started() bool
        +getCount() uint16_t
        +servicesScan(service_name, proto) uint16_t
        +getRecord(pos) mdns_result_t*
        +freeServiceScan() void

        -registerAnnouncedServices() bool
        -registerDeviceInfoService() bool
    }
```

### Riferimento dei metodi

| Metodo | Descrizione |
|---|---|
| `begin()` | Inizializza lo stack mDNS di ESP-IDF, imposta il nome host e il nome dell'istanza, quindi registra tutti i servizi. Chiama prima `end()` se è già avviato. |
| `end()` | Rimuove tutti i servizi registrati, libera lo stack mDNS e libera eventuali risultati di scansione in sospeso. Sicuro da chiamare quando non è avviato. |
| `handle()` | Segnaposto senza operazioni — riservato a future attività periodiche. Chiamato da `ESP3DNetworkServices::handle()`. |
| `refreshAnnouncements()` | Chiama `mdns_service_remove_all()` e poi riesegue `registerAnnouncedServices()`, rileggendo NVS. Se `remove_all` non riesce, ripiega su un ciclo completo `end()`/`begin()`. |
| `servicesScan(service, proto)` | Interroga la rete per un dato tipo di servizio (predefinito `_esp3d._tcp`), blocca fino a 3 000 ms e popola l'elenco interno dei risultati. Restituisce il numero di record. |
| `getRecord(pos)` | Restituisce il record all'indice `pos`, oppure il record successivo in sequenza quando `pos == -1` (modalità iteratore). Restituisce `nullptr` se fuori intervallo o se non è avviato. |
| `freeServiceScan()` | Rilascia tutti i risultati della scansione tramite `mdns_query_results_free()` e azzera l'iteratore. |

---

## Servizi mDNS registrati

```mermaid
graph LR
    subgraph always [Sempre registrato]
        S1["_esp3d._tcp<br/>porta: ESP3D_MDNS_ESP3D_TCP_PORT predefinito 8080<br/>TXT: firmware, versione"]
        S2["_device-info._tcp<br/>porta: ESP3D_MDNS_ESP3D_TCP_PORT<br/>TXT: da 10 a 21 record"]
    end
    subgraph conditional [Condizionale - funzionalità + NVS a runtime]
        S3["_http._tcp oppure _https._tcp<br/>porta: http_port da NVS<br/>condizione: ESP3D_HTTP_FEATURE + http_on"]
        S4["_ws._tcp<br/>porta: http_port<br/>TXT: uri, sottoprocollo<br/>condizione: ESP3D_WS_SERVER_SERVICE_FEATURE + ws_on"]
        S5["_webdav._tcp<br/>porta: http_port<br/>TXT: percorso<br/>condizione: ESP3D_WEBDAV_SERVICES_FEATURE + webdav_on"]
        S6["_telnet._tcp<br/>porta: socket_port da NVS<br/>condizione: ESP3D_SOCKET_SERVER_FEATURE + socket_on"]
    end
```

### Sequenza di chiamata della registrazione

```mermaid
flowchart TD
    A[registerAnnouncedServices] --> B["mdns_service_add _esp3d._tcp<br/>TXT: firmware + versione + personalizzato"]
    B --> C[registerDeviceInfoService]
    C --> D["mdns_service_add _device-info._tcp<br/>TXT: record fissi + record condizionali"]
    D --> E{ESP3D_HTTP_FEATURE AND http_on?}
    E -->|Sì| F["mdns_service_add _http._tcp o _https._tcp"]
    F --> G{ESP3D_WS_SERVER_SERVICE_FEATURE AND ws_on?}
    G -->|Sì| H["mdns_service_add _ws._tcp"]
    G -->|No| I{ESP3D_WEBDAV_SERVICES_FEATURE AND webdav_on?}
    H --> I
    I -->|Sì| J["mdns_service_add _webdav._tcp"]
    I -->|No| K{ESP3D_SOCKET_SERVER_FEATURE AND socket_on?}
    J --> K
    E -->|No| K
    K -->|Sì| L["mdns_service_add _telnet._tcp"]
    K -->|No| M[return true]
    L --> M
```

---

## Record TXT di `_device-info._tcp`

### Record fissi (sempre presenti)

| Chiave | Valore | Origine |
|---|---|---|
| `name` | Nome host del dispositivo | `esp3dWifiClient.getHostName()` |
| `board` | Architettura del chip | `CONFIG_IDF_TARGET` (ad es. `"esp32"`, `"esp32s3"`) |
| `fw` | Base del firmware | `ESP3D_CODE_BASE` (`"ESP3D-X"`) |
| `ver` | Versione del firmware | `ESP3D_X_VERSION` (ad es. `"2.0.0.a14"`) |
| `target` | Destinazione del firmware CNC | `ESP3D_TARGET_NAME` (ad es. `"FluidNC"`, `"grblHAL"`) |
| `sdk` | Versione ESP-IDF | `IDF_VER` (ad es. `"v5.4.3"`) |
| `flash` | Dimensione del chip flash | `esp_flash_get_size()` (ad es. `"16.00 MB"`) |
| `auth` | Stato dell'autenticazione | `"enabled"` / `"disabled"` — `ESP3D_AUTHENTICATION_FEATURE` a tempo di compilazione |
| `log` | Backend/livello del log | `ESP3D_LOG_BACKEND` + `ESP3D_LOG` a tempo di compilazione (ad es. `"serial/debug"`, `"none"`) |
| `fs` | Nome del FS su flash + dimensione totale | `flashFs.getFileSystemName()` + `getSpaceInfo()` (ad es. `"LittleFS/1.44 MB"`) |

#### Formato del valore `log`

Formato: `"<backend>/<level>"` oppure `"none"` quando il logging è completamente disabilitato (`ESP3D_LOG == 0`).

| Token del backend | Condizione di compilazione |
|---|---|
| `serial` | `ESP3D_LOG_BACKEND_SERIAL` (predefinito) |
| `sd` | `ESP3D_LOG_BACKEND_SD` |
| `uart2` | `ESP3D_LOG_BACKEND_UART2` |
| `telnet` | `ESP3D_LOG_BACKEND_TELNET` |
| `websocket` | `ESP3D_LOG_BACKEND_WEBSOCKET` |

| Token del livello | Condizione di compilazione |
|---|---|
| `all` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ALL` (4) |
| `debug` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_DEBUG` (3) |
| `warning` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_WARNING` (2) |
| `error` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ERROR` (1) |

Consulta [esp3d_log.md](esp3d_log.md) per la documentazione completa sul logging.

### Record condizionali

Un record è assente quando la funzionalità non è compilata, oppure quando l'impostazione NVS segnala che è inattiva.

| Chiave | Valore di esempio | Condizione | Origine |
|---|---|---|---|
| `psram` | `"8.00 MB"` | `CONFIG_SPIRAM` | `esp_psram_get_size()` |
| `notification` | `"telegram"` / `"email"` / `"pushover"` / `"ifttt"` / `"whatsapp"` / `"homeassistant"` | `ESP3D_NOTIFICATIONS_FEATURE` **e** tipo ≠ none (NVS) | impostazione `esp3d_notification_type` |
| `camera` | `"ESP32 Cam"` | `ESP3D_CAMERA_FEATURE` | `esp3d_camera.GetModelString()` |
| `bt` | `"pendant/AA:BB:CC:DD:EE:FF"` | `ESP3D_BT_SERIAL_FEATURE` oppure `ESP3D_BT_BLE_FEATURE` | nome host + `esp3dNetwork.getBTMac()` |
| `sensor` | `"DHT22"` / `"BMP280"` / `"BME280"` / `"ANALOG"` | `ESP3D_SENSOR_FEATURE` | `ESP3DSensor::getModelString()` |
| `sd-update` | `"ON"` / `"OFF"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` (NVS) | `esp3d_check_update_on_sd` |
| `web-update` | `"enabled"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_HTTP_FEATURE` (a tempo di compilazione) | — |
| `time` | `"ntp"` / `"manual"` | `ESP3D_TIMESTAMP_FEATURE` (NVS) | `esp3d_use_internet_time` |
| `sd` | `"SPI"` / `"SDIO"` | `ESP3D_SD_CARD_FEATURE` (a tempo di compilazione tramite la configurazione della scheda) | `esp3dSdConfig.interface_type` |
| `usb` | `"enabled"` | `ESP3D_USB_SERIAL_FEATURE` (a tempo di compilazione) | — |
| `usb-cdc` (a14) | `"enabled"` | `ESP3D_USB_CDC_DEVICE_FEATURE` (a tempo di compilazione) | — |

> `usb-cdc` usa lo stesso slot di `usb`: `USB_CDC_DEVICE_SERVICE` e `USB_SERIAL_SERVICE` sono mutualmente esclusivi (`cmake/sanity_check.cmake`), quindi i 21 slot integrati restano validi.
| `ssdp` | `"enabled"` | `ESP3D_SSDP_FEATURE` (a tempo di compilazione) | — |

> **`notification`**: assente quando il tipo è `none`. Un record mancante significa che non c'è alcun canale di notifica attivo, non che la funzionalità sia assente.

> **`bt`**: Bluetooth e WiFi sono mutualmente esclusivi sulle schede senza PSRAM. Quando BT è attivo, WiFi è disattivato e mDNS non viene eseguito; questo record è riservato alle future schede con supporto per radio dual. Consulta [Network_&_Web_Services.md](Network_and_Web_Services.md) per il modello di risorse delle funzionalità.

---

## Flusso di creazione dei record TXT

```mermaid
flowchart TD
    A[registerDeviceInfoService chiamato] --> B[Buffer di valori sullo stack<br/>flash_val fs_val log_val ...]
    B --> C[Calcola la dimensione della flash tramite esp_flash_get_size]
    C --> D[Calcola fs_val da flashFs]
    D --> E[Calcola log_val dalle costanti di compilazione]
    E --> F[Dichiara l'array txt - mdns_txt_item_t txt 21 + CUSTOM_MAX]
    F --> G[Riempi i record fissi<br/>name board fw ver target sdk flash auth log fs]
    G --> H{Guardie delle funzionalità}
    H -->|CONFIG_SPIRAM| I[aggiungi psram]
    H -->|ESP3D_NOTIFICATIONS_FEATURE| J[leggi NVS - aggiungi notifica]
    H -->|ESP3D_CAMERA_FEATURE| K[aggiungi camera]
    H -->|ESP3D_BT_FEATURE| L[aggiungi bt]
    H -->|ESP3D_SENSOR_FEATURE| M[aggiungi sensore]
    H -->|UPDATE_FEATURE + SD| N[leggi NVS - aggiungi sd-update]
    H -->|UPDATE_FEATURE + HTTP| O[aggiungi web-update]
    H -->|ESP3D_TIMESTAMP_FEATURE| P[leggi NVS - aggiungi time]
    H -->|ESP3D_SD_CARD_FEATURE| Q[aggiungi sd]
    H -->|ESP3D_USB_SERIAL_FEATURE| R[aggiungi usb]
    H -->|ESP3D_SSDP_FEATURE| S[aggiungi ssdp]
    I & J & K & L & M & N & O & P & Q & R & S --> T{ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT definito?}
    T -->|Sì| U[Unisci record personalizzati<br/>sovrascrivi chiavi esistenti o aggiungi nuove]
    T -->|No| V[mdns_service_add _device-info._tcp con n record]
    U --> V
```

## Personalizzazione

I record TXT personalizzati a livello di scheda e a livello di progetto vengono iniettati in fase di compilazione tramite `customizations/mdns/customizations.h`. Lo stesso header è presente nella directory `customizations/` di ogni scheda, quindi le sostituzioni specifiche della scheda hanno la precedenza sui valori predefiniti a livello di progetto.

### Macro

| Macro | Si applica a | Effetto |
|---|---|---|
| `ESP3D_MDNS_CUSTOM_ESP3D_TXT` | `_esp3d._tcp` | Elenco di voci `{ "key", "value" }`. Le chiavi già presenti nell'elenco integrato sostituiscono il loro valore; le nuove chiavi vengono aggiunte. |
| `ESP3D_MDNS_CUSTOM_ESP3D_TXT_MAX` | `_esp3d._tcp` | Dimensione dell'allocazione nello stack per le voci personalizzate. Deve essere uguale al numero di voci in `ESP3D_MDNS_CUSTOM_ESP3D_TXT`. Predefinito: `0`. |
| `ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT` | `_device-info._tcp` | Stesso comportamento di unione: sostituzione o aggiunta. Chiavi integrate che possono essere sostituite: `name`, `board`, `fw`, `ver`, `target`, `sdk`, `flash`, `auth`, `log`, `fs`, `psram`, `notification`, `camera`, `bt`, `sensor`, `sd-update`, `web-update`, `time`, `sd`, `usb`, `ssdp`. |
| `ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT_MAX` | `_device-info._tcp` | Limite massimo dell'allocazione nello stack. Ogni voce occupa 8 byte su ESP32 (due puntatori). Predefinito: `0`. |
| `ESP3D_MDNS_ESP3D_TCP_PORT` | Entrambi i servizi | Porta di discovery per `_esp3d._tcp` e `_device-info._tcp`. Predefinito: `8080`. Sostituiscila in fase di compilazione se necessario; non è legata alla porta di ascolto HTTP. |

### Esempio: aggiungere un record `vendor`

```c
// customizations/mdns/customizations.h
#define ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT_MAX 2
#define ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT \
    { "vendor", "MyCompany" },            \
    { "model",  "My Custom Board" },
```

> Tutti i valori stringa **devono essere letterali stringa di compilazione**. Durante la registrazione TXT non viene allocata memoria nell'heap; tutti i buffer sono locali sullo stack dentro `registerDeviceInfoService()` e vengono consumati da `mdns_service_add()` prima che la funzione restituisca.

---

## API di scansione: individuazione di altri dispositivi ESP3D

`ESP3DmDNS` funge anche da scanner client. Qualsiasi codice può interrogare la rete locale per individuare altri dispositivi ESP3D e scorrere i risultati.

```mermaid
sequenceDiagram
    participant Caller
    participant MDNS as ESP3DmDNS
    participant IDF as ESP-IDF mdns

    Caller->>MDNS: servicesScan("_esp3d", "_tcp")
    MDNS->>MDNS: freeServiceScan() - rilascia i risultati precedenti
    MDNS->>IDF: mdns_query_ptr(service, proto, 3000 ms, MAX_RESULTS)
    IDF-->>MDNS: mdns_result_t* elenco o NULL
    MDNS->>MDNS: conta i risultati - reimposta _currentresult
    MDNS-->>Caller: count

    loop mentre count > 0
        Caller->>MDNS: getRecord(-1) - modalità iteratore
        MDNS-->>Caller: mdns_result_t* - fa avanzare il puntatore interno
    end

    Caller->>MDNS: freeServiceScan()
    MDNS->>IDF: mdns_query_results_free()
```

`getRecord(pos)` supporta anche l'accesso diretto per indice: passa un `pos` non negativo per scorrere la lista concatenata per indice.

La scansione resta in blocco fino a 3 000 ms in attesa delle risposte PTR. Chi la chiama non deve eseguirla dal task LVGL: usare invece un task FreeRTOS in background.

---

## Integrazione con i comandi ESP

Diversi comandi ESP chiamano `refreshAnnouncements()` immediatamente dopo aver salvato una modifica a un'impostazione di rete, così l'annuncio mDNS resta coerente senza un riavvio completo.

| Comando | Attivazione |
|---|---|
| `[ESP120]` | Modifica della modalità WiFi |
| `[ESP121]` | Porta HTTP o HTTP attivo/disattivo |
| `[ESP130]` | Modifica di SSID/credenziali WiFi |
| `[ESP131]` | Modifica della password WiFi |
| `[ESP160]` | Modifica del tipo di notifica |
| `[ESP190]` | Ripristino di fabbrica / modifica dell'hostname |
| `[ESP401]` | Scrittura di un'impostazione generica (hostname, WS, HTTP, ecc.) |

`refreshAnnouncements()` è protetta da `if (esp3dmDNS.started())` in ogni punto di chiamata: non fa nulla quando mDNS non è in esecuzione (ad esempio durante l'avvio iniziale, prima che venga eseguito l'avvio differito).

---

## Progettazione della memoria

Tutti i buffer dei valori TXT sono **allocati sullo stack** dentro `registerDeviceInfoService()`:

| Buffer | Dimensione | Scopo |
|---|---|---|
| `flash_val[16]` | 16 B | Stringa con la dimensione del chip flash |
| `fs_val[32]` | 32 B | Stringa con nome e dimensione del FS |
| `log_val[20]` | 20 B | Stringa con backend/livello del log |
| `psram_val[16]` | 16 B | Dimensione della PSRAM (condizionale) |
| `bt_val[52]` | 52 B | Hostname BT + MAC (condizionale) |
| `txt[21 + CUSTOM_MAX]` | varia | Coppie di puntatori `mdns_txt_item_t` |

Tutti i buffer vengono consumati da `mdns_service_add()` all'interno dello stesso stack frame. Lo stack mDNS di ESP-IDF copia le stringhe internamente prima che la chiamata restituisca, quindi non è necessaria alcuna allocazione nell'heap e non esiste alcun rischio di puntatore penzolante.

Il numero massimo di slot TXT integrati è **21**. Questo valore deve essere incrementato nella dichiarazione dell'array quando si aggiungono nuovi record integrati.

---

## Relazione con SSDP

mDNS e SSDP servono lo stesso scopo di individuazione dei dispositivi per protocolli diversi (mDNS/DNS-SD per i client Bonjour/Avahi; SSDP/UPnP per Windows e altri client UPnP). Vengono sempre avviati in sequenza — prima mDNS, poi SSDP — per evitare una pressione simultanea sull'heap da parte di due grandi inizializzazioni di rete. Consulta [Network_&_Web_Services.md](Network_and_Web_Services.md) per la panoramica del modulo dei servizi di rete.

```mermaid
timeline
    title Service startup sequence (approximate)
    section Network ready
        WiFi STA connected : netif up
    section ESP3DNetworkServices begin()
        Authentication : started
        HTTP server : started
        Notifications : started
    section Deferred via handle() loop
        mDNS : ANNOUNCE_DEFER_MS after begin()
        SSDP : SSDP_AFTER_MDNS_MS after mDNS
        Socket client : SOCKET_CLIENT_DEFER_MS after begin()
```

---

## File

| File | Ruolo |
|---|---|
| `main/modules/mdns/esp3d_mdns.h` | Dichiarazione della classe `ESP3DmDNS`; valore predefinito di `ESP3D_MDNS_ESP3D_TCP_PORT` |
| `main/modules/mdns/esp3d_mdns.cpp` | `begin()`, `end()`, `refreshAnnouncements()`, `registerAnnouncedServices()`, `registerDeviceInfoService()`, API di scansione |
| `customizations/mdns/customizations.h` | Macro di personalizzazione dei record TXT a livello di progetto (predefinito: tutte disattivate) |
| `boards/<board>/customizations/mdns/customizations.h` | Override specifici della scheda — hanno la precedenza rispetto al livello di progetto |
| `main/modules/network/esp3d_network_services.cpp` | Orchestrazione dell'avvio differito; chiama `esp3dmDNS.begin()` / `end()` |
| `main/core/commands/esp120.cpp` … `esp401.cpp` | Punti di chiamata di `refreshAnnouncements()` dopo le modifiche alle impostazioni |


## Documenti di progettazione (repository)

- [mdns](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md)
