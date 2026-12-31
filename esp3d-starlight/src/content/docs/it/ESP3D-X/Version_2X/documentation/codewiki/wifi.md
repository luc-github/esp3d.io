---
title: "Modulo WiFi"
---

# Modulo WiFi

Il modulo WiFi (`main/modules/wifi/`) gestisce il ciclo di vita del driver WiFi di basso livello per il firmware della pulsantiera CNC Pibot. Incapsula sia la modalità **Station (STA)** — in cui la pulsantiera si collega a un access point esistente — sia la modalità **Access Point (AP)** — in cui la pulsantiera stessa diventa un AP per connessioni dirette dei client. Tutti i servizi di rete di livello superiore (HTTP, mDNS, SSDP, WebSocket) vengono avviati e arrestati da questo modulo in seguito agli eventi di connessione.

> **Vedi anche:**
> - [Modulo di rete](network.md) — orchestra quale modalità radio è attiva e chiama questo modulo
> - [Gestione delle connessioni](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — ciclo di vita complessivo della connessione su tutti i transport
> - [Matrice funzionalità / risorse](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — modello di utilizzo dei transport WiFi e CNC e vincoli di build
> - [Vincoli di memoria di ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — impatto sull'heap dell'esecuzione di WiFi

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph Core_Platform
        ESP3DX["ESP3DX\n(main.cpp)"]
        ESP3DSettings["ESP3DSettings\n(config basata su NVS)"]
        ESP3DValues["ESP3DValues\n(stato osservabile)"]
        ESP3DCommands["ESP3DCommands\n(smistamento dei messaggi)"]
    end

    subgraph Network_Layer
        ESP3DNetwork["ESP3DNetwork\norchestratore"]
        ESP3DXNetwork["ESP3DXNetwork\n(networkTask / FreeRTOS)"]
        ESP3DNetworkServices["ESP3DNetworkServices\n(HTTP, mDNS, SSDP…)"]
    end

    subgraph WiFi_Module["Modulo WiFi (attuale)"]
        ESP3DWifiClient["ESP3DWifiClient\n(singleton esp3dWifiClient)"]
        STA["Implementazione STA\nesp3d_wifi_sta.cpp"]
        AP["Implementazione AP\nesp3d_wifi_ap.cpp"]
    end

    subgraph ESP_IDF
        esp_wifi["esp_wifi_*\n(driver radio)"]
        esp_netif["esp_netif_*\n(stack TCP/IP)"]
        esp_event["esp_event\n(loop degli eventi)"]
        freertos_eg["FreeRTOS EventGroup"]
    end

    ESP3DX --> ESP3DXNetwork
    ESP3DXNetwork --> ESP3DNetwork
    ESP3DNetwork --> ESP3DWifiClient

    ESP3DWifiClient --> STA
    ESP3DWifiClient --> AP

    STA --> esp_wifi
    STA --> esp_netif
    STA --> esp_event
    STA --> freertos_eg

    AP --> esp_wifi
    AP --> esp_netif
    AP --> esp_event

    STA --> ESP3DValues
    STA --> ESP3DSettings
    STA --> ESP3DNetworkServices
    STA --> ESP3DCommands
    AP  --> ESP3DSettings
    AP  --> ESP3DNetworkServices
    AP  --> ESP3DCommands

    style WiFi_Module fill:#d4edff,stroke:#0077cc
```

## File principali

| File | Scopo |
|------|---------|
| `main/modules/wifi/esp3d_wifi_client.h` | Dichiarazione della classe: `ESP3DWifiClient`, `ESP3DIpInfos`, `ESP3DIpMode` |
| `main/modules/wifi/esp3d_wifi_sta.cpp` | Gestore eventi STA, `connect()`, `disconnect()`, `deinit()` |
| `main/modules/wifi/esp3d_wifi_ap.cpp` | Gestore eventi AP, `startAP()`, `stopAP()` |

Tutti e tre i file vengono compilati solo quando `ESP3D_WIFI_FEATURE` è abilitato nella configurazione di build.

---

## Riferimento della classe: `ESP3DWifiClient`

Una classe singleton `final` esposta come `extern ESP3DWifiClient esp3dWifiClient`. Gestisce sia i netif STA e AP sia il driver WiFi ESP-IDF sottostante.

```mermaid
classDiagram
    class ESP3DWifiClient {
        -bool _useStaticIp
        -bool _auto_reconnect_disabled
        -bool _wifi_sta_active
        -bool _wifi_driver_started
        -bool _need_services_restart
        -esp_netif_t* _wifiApPtr
        -esp_netif_t* _wifiStaPtr
        -EventGroupHandle_t _s_wifi_event_group
        -string _hostname

        +connect() bool
        +disconnect() bool
        +deinit() bool
        +isConnected() bool
        +userDisconnect() void

        +startAP(configMode, limited) bool
        +stopAP() bool

        +hasLostIp() bool
        +getLocalIp(ipInfo) bool
        +getLocalIpString() const char*
        +getSignal(RSSI, filter) int32_t
        +getAPMac() const char*
        +getSTAMac() const char*

        +disableAutoReconnect() void
        +clearAutoReconnectDisabled() void
        +isAutoReconnectDisabled() bool
        +isWifiDriverStarted() bool
        +setNeedServicesRestart(v) void
        +needServicesRestart() bool
        +useStaticIp() bool
        +getEventGroup() EventGroupHandle_t
        +getHostName() const char*
    }

    class ESP3DIpInfos {
        +esp_netif_ip_info_t ip_info
        +esp_netif_dns_info_t dns_info
    }

    class ESP3DIpMode {
        <<enumeration>>
        dhcp = 0
        staticIp = 1
    }

    ESP3DWifiClient --> ESP3DIpInfos : restituisce tramite getLocalIp()
    ESP3DWifiClient --> ESP3DIpMode : legge da NVS
```

### Flag di stato

| Flag | Significato |
|------|---------|
| `_wifi_sta_active` | STA è completamente connessa e i servizi di rete sono in esecuzione |
| `_wifi_driver_started` | `esp_wifi_start()` è stato chiamato e non è ancora seguito da `esp_wifi_stop()` |
| `_auto_reconnect_disabled` | L'utente ha disconnesso esplicitamente; la riconnessione automatica è soppressa |
| `_need_services_restart` | IP riottenuto durante la riconnessione automatica; i servizi di rete devono essere riavviati dal prossimo ciclo `handle()` |

---

## Modalità STA: ciclo di vita della connessione

### Flusso di `connect()`

```mermaid
flowchart TD
    A([connect chiamato]) --> B{SSID configurato?}
    B -->|No| Z([return false])
    B -->|Sì| C[Crea FreeRTOS EventGroup]
    C --> D{_wifiStaPtr esiste?}
    D -->|No| E[esp_netif_create_default_wifi_sta]
    D -->|Sì| F{Driver WiFi inizializzato?}
    E --> F
    F -->|No| G[esp_wifi_init\n+ WIFI_STORAGE_RAM]
    F -->|Sì| H[Riusa il driver esistente]
    G --> I[Registra i gestori degli eventi\nWIFI_EVENT + IP_EVENT]
    H --> I
    I --> J[Leggi NVS: SSID, password, modalità IP]
    J --> K{Modalità IP statico?}
    K -->|Sì| L[Ferma il client DHCP\nImposta IP statico / GW / maschera / DNS]
    K -->|No| M[Avvia il client DHCP]
    L --> N[Configura wifi_config_t\nSSID, password, metodo di scansione]
    M --> N
    N --> O[Imposta hostname + init NetBIOS]
    O --> P[esp_wifi_start]
    P --> Q[xEventGroupWaitBits\nmax 45 secondi]
    Q --> R{Bit ricevuti?}
    R -->|WIFI_CONNECTED_BIT| S[Leggi IP da netif]
    R -->|WIFI_FAIL_BIT| T[Registra errore]
    R -->|Timeout| U[Registra timeout\nimposta stato su '?']
    S --> V[Invia messaggio IP\nimposta stato 'C'\navvia NetworkServices]
    T --> W([Restituisci false])
    U --> W
    V --> X([Restituisci true])
```

### Macchina a stati di tentativi e riconnessione

Il gestore degli eventi STA (`wifi_sta_event_handler`) implementa una strategia di tentativi a livelli coordinata tramite un `EventGroupHandle_t` di FreeRTOS.

```mermaid
stateDiagram-v2
    [*] --> Connecting : WIFI_EVENT_STA_START\nclearAutoReconnectDisabled()\nstatus = T

    Connecting --> Associated : esp_wifi_connect() OK
    Associated --> GotIP : IP_EVENT_STA_GOT_IP\nWIFI_CONNECTED_BIT impostato
    GotIP --> Active : connect() sbloccato\nstatus = C\nNetworkServices.begin()

    Connecting --> ConnectFailed : errore esp_wifi_connect()\nWIFI_FAIL_BIT impostato

    Active --> LostIP : IP_EVENT_STA_LOST_IP\nstatus = ?
    LostIP --> Reconnected : IP_EVENT_STA_GOT_IP\nstatus = C\nneedServicesRestart = true
    Reconnected --> Active : NetworkServices riavviato\nda networkTask handle()

    Active --> Disconnected : WIFI_EVENT_STA_DISCONNECTED

    Disconnected --> AuthFailed : reason == AUTH_FAIL\noppure 4WAY_HANDSHAKE_TIMEOUT\nstatus = A\nauto_reconnect_disabled = true\nWIFI_FAIL_BIT impostato

    Disconnected --> Retrying : retry_num < 10\nstatus = ?\nesp_wifi_connect()
    Retrying --> Associated : connect OK
    Retrying --> RetryFailed : retry_num >= 10\nWIFI_FAIL_BIT impostato

    Disconnected --> Stopped : isAutoReconnectDisabled()\nnon tentare di nuovo

    ConnectFailed --> [*]
    AuthFailed --> [*]
    RetryFailed --> [*]
```

**Codici di motivo di disconnessione gestiti esplicitamente:**

| Motivo | Codice | Comportamento |
|--------|------|-----------|
| `WIFI_REASON_AUTH_FAIL` | 202 | Interrompe immediatamente i tentativi; stato → `"A"` |
| `WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT` | 204 | Come AUTH_FAIL (indicatore tipico di password errata) |
| Qualsiasi altro motivo | — | Riprova fino a un massimo di `ESP3D_STA_MAXIMUM_RETRY` (10) volte |

**Timeout:** `connect()` attende al massimo `ESP3D_WIFI_CONNECT_TIMEOUT_MS` (45 000 ms) `WIFI_CONNECTED_BIT` o `WIFI_FAIL_BIT`. Questo impedisce che il task di rete si blocchi all'infinito quando un AP associa ma non risponde mai al DHCP.

---

## Correzioni di sicurezza (a14)

- **Copia di SSID / password:** `wifi_config` viene azzerato, poi SSID e password vengono copiati con `memcpy(…, strnlen(…, sizeof(field)))` invece di `strcpy()`: i campi sono array di dimensione fissa, non stringhe C, quindi un SSID di 32 byte o una password di 64 byte non possono più sovraccaricarli (STA e AP).
- **AP:** il buffer della password è di 65 byte (prima era 32, troppo piccolo per una passphrase WPA2 di 64 caratteri) e `ap.ssid_len` viene calcolato dall'SSID (prima veniva calcolato dalla password).
- **`getLocalIp()`:** la netif viene scelta in base alla modalità radio attiva (`wifi_sta` → netif STA; `wifi_ap`, `wifi_ap_config`, `wifi_ap_limited` → netif AP). La netif STA viene mantenuta attiva da `disconnect()` (per esempio una connessione STA fallita che ripiega sull'AP di setup), quindi la sua semplice presenza non significava che STA fosse il ruolo attivo e, in modalità AP di setup, si leggeva la netif STA (senza indirizzo) invece di quella AP.

---

## Modalità AP: avvio e chiusura

### Flusso di `startAP()`

```mermaid
flowchart TD
    A([startAP chiamato]) --> B{_wifiApPtr impostato?}
    B -->|Sì| C[Prima stopAP]
    C --> D{Driver WiFi inizializzato?}
    B -->|No| D
    D -->|No| E[esp_wifi_init\n+ WIFI_STORAGE_RAM]
    D -->|Sì| F[Riutilizza driver esistente]
    E --> G[Registra wifi_ap_event_handler]
    F --> G
    G --> H[Legge NVS: SSID, password,\ncanale, IP statico]
    H --> I[esp_netif_create_default_wifi_ap]
    I --> J[Arresta il server DHCP\nImposta le info IP\nRiavvia il server DHCP]
    J --> K[esp_wifi_set_mode WIFI_MODE_AP]
    K --> L[esp_wifi_set_config]
    L --> M[esp_wifi_start]
    M --> N[Imposta il nome host]
    N --> O[esp_netif_get_ip_info]
    O --> P{Informazioni IP OK?}
    P -->|Sì| Q[Genera il messaggio di successo]
    P -->|No| R[Genera il messaggio di fallimento]
    Q --> S[Inviare il messaggio a tutti i client]
    R --> S
    S --> T{successo E NON limitato?}
    T -->|Sì| U[NetworkServices.begin]
    T -->|No| V([Restituire il flag di successo])
    U --> V
```

**`configMode` vs AP normale:**

| Flag | Gateway in netif | Caso d'uso |
|------|-----------------|---------|
| `configMode = true` | Uguale all'IP dell'AP | Portale di configurazione — l'AP funge da gateway predefinito |
| `configMode = false` | `0` (nessuno) | AP standard — i client ricevono l'IP ma senza routing |

**`limited = true`:** l'AP viene avviato ma `NetworkServices.begin()` viene soppresso. Usato quando è richiesto solo il PHY WiFi senza avviare l'intero stack HTTP/mDNS/SSDP.

**AP aperta vs protetta:**

| Password | Modalità di autenticazione |
|----------|-----------|
| Stringa vuota | `WIFI_AUTH_OPEN` |
| Stringa non vuota | `WIFI_AUTH_WPA_WPA2_PSK` |

---

## Ciclo di vita del driver: teardown soft vs completo

Il driver WiFi (`esp_wifi_init` / `esp_wifi_deinit`) **non** viene chiamato a ogni `disconnect()` o `stopAP()`. Riutilizzare il driver già inizializzato evita la frammentazione ripetuta dell'heap e la latenza di avvio nei vari cicli di riconnessione.

```mermaid
sequenceDiagram
    participant Network as ESP3DNetwork
    participant WifiClient as ESP3DWifiClient
    participant EspWifi as esp_wifi_*
    participant EspNetif as esp_netif_*

    Note over Network,EspNetif: Disconnessione leggera (STA) - il driver resta attivo
    Network->>WifiClient: disconnect()
    WifiClient->>EspWifi: esp_wifi_disconnect()
    WifiClient->>EspWifi: esp_wifi_stop()
    WifiClient->>EspNetif: esp_netif_dhcpc_stop()
    Note right of WifiClient: _wifiStaPtr mantenuto\nDriver non deinizializzato\n_wifi_driver_started = false

    Note over Network,EspNetif: Arresto del Soft AP - il driver resta attivo
    Network->>WifiClient: stopAP()
    WifiClient->>EspWifi: esp_wifi_stop()
    WifiClient->>EspNetif: esp_wifi_clear_default_wifi_driver_and_handlers
    WifiClient->>EspNetif: esp_netif_destroy_default_wifi(_wifiApPtr)
    Note right of WifiClient: _wifiApPtr = nullptr\nDriver non deinizializzato

    Note over Network,EspNetif: Deinizializzazione completa - quando si esce del tutto dal WiFi
    Network->>WifiClient: deinit()
    WifiClient->>WifiClient: stopAP() se l'AP è attivo
    WifiClient->>WifiClient: disconnect() se il gruppo di eventi è impostato
    WifiClient->>EspNetif: esp_wifi_clear_default_wifi_driver_and_handlers(_wifiStaPtr)
    WifiClient->>EspNetif: esp_netif_destroy_default_wifi(_wifiStaPtr)
    WifiClient->>EspWifi: esp_wifi_deinit()
    Note right of WifiClient: Tutte le netif liberate\nDriver completamente rilasciato
```

| Metodo | Driver dopo | STA netif dopo | AP netif dopo |
|--------|-------------|-----------------|----------------|
| `disconnect()` | Arrestato (non deinizializzato) | Mantenuta | Invariata |
| `stopAP()` | Non deinizializzato | Invariata | Distrutta |
| `deinit()` | Completamente deinizializzato | Distrutta | Distrutta |

---

## Impostazioni NVS utilizzate

Il modulo legge le seguenti impostazioni da `ESP3DSettings` (con supporto NVS).

### Impostazioni STA

| Indice dell'impostazione | Tipo | Descrizione |
|---------------|------|-------------|
| `esp3d_sta_ssid` | string (32) | SSID dell'AP di destinazione |
| `esp3d_sta_password` | string (64) | Passphrase WPA2 |
| `esp3d_sta_ip_mode` | byte | `0` = DHCP, `1` = statico |
| `esp3d_sta_ip_static` | uint32 | IP statico (IPv4 compattato) |
| `esp3d_sta_gw_static` | uint32 | Gateway statico |
| `esp3d_sta_mask_static` | uint32 | Maschera di rete statica |
| `esp3d_sta_dns_static` | uint32 | DNS primario statico |

### Impostazioni AP

| Indice dell'impostazione | Tipo | Descrizione |
|---------------|------|-------------|
| `esp3d_ap_ssid` | string (32) | SSID dell'AP da diffondere |
| `esp3d_ap_password` | string (64) | Passphrase WPA2 (vuota = rete aperta) |
| `esp3d_ap_channel` | byte | Canale WiFi (1–13) |
| `esp3d_ap_ip_static` | uint32 | Indirizzo IP dell'AP (base del pool DHCP) |

### Comune

| Indice dell'impostazione | Tipo | Descrizione |
|---------------|------|-------------|
| `esp3d_hostname` | string (32) | Nome host mDNS / NetBIOS (NetBIOS troncato a 15 caratteri) |

---

## Valori osservabili dello stato della connessione

Il modulo WiFi scrive in `ESP3DValuesIndex::connection_status` (e condizionalmente in `server_status`). Questi guidano l'interfaccia web tramite il sistema observable/sottoscrizione di `ESP3DValues`.

| Valore | Significato | Scrittura quando |
|-------|---------|-------------|
| `"U"` | Non inizializzato | Avvio del sistema |
| `"T"` | Tentativo di connessione | `WIFI_EVENT_STA_START` viene generato |
| `"C"` | Connesso (IP ottenuto) | `IP_EVENT_STA_GOT_IP` / percorso di successo di `connect()` |
| `"?"` | Disconnesso / IP perso | `STA_DISCONNECTED`, `STA_LOST_IP`, timeout di connessione |
| `"A"` | Autenticazione non riuscita | motivo `AUTH_FAIL` / `4WAY_HANDSHAKE_TIMEOUT` |

**Protezione del link CNC radio (a14):** sia `connection_status` sia `server_status` vengono scritti solo quando `ESP3DNetwork::radioIsCncLink()` è vero (il client in uscita CNC è il socket WiFi o il client WebSocket, oppure BT). Il gestore degli eventi STA passa da `wifi_sta_set_connection_status()`. Per le configurazioni CNC seriale, UART Ext o USB, WiFi è esclusivamente l'accesso remoto/di debug; scrivere questi valori qui sovrascriverebbe lo stato del trasporto CNC a ogni evento WiFi (prima di a14 solo `server_status` era protetto, e solo per `socket_client`). Vedi [network.md](network.md).

---

## Flusso dei dati: connessione STA

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant WIFI as ESP3DWifiClient
    participant EVT as wifi_sta_event_handler
    participant VAL as ESP3DValues
    participant SVC as ESP3DNetworkServices
    participant CMD as ESP3DCommands

    NET->>WIFI: connect()
    WIFI->>VAL: connection_status = "?"
    WIFI->>WIFI: crea EventGroup\nregistra gli handler WIFI + IP

    WIFI->>WIFI: esp_wifi_set_mode(STA)\nesp_wifi_set_config\nesp_wifi_start()

    Note over EVT: WIFI_EVENT_STA_START viene attivato
    EVT->>VAL: connection_status = "T"
    EVT->>WIFI: esp_wifi_connect()

    Note over EVT: IP_EVENT_STA_GOT_IP viene attivato
    EVT->>WIFI: xEventGroupSetBits(WIFI_CONNECTED_BIT)

    WIFI->>WIFI: xEventGroupWaitBits sblocca
    WIFI->>CMD: dispatch("Connected to SSID\n")
    WIFI->>VAL: connection_status = "C"
    WIFI->>SVC: begin()

    Note over SVC: Avvia HTTP, mDNS, SSDP,\nclient/server socket come configurato
```

## Flusso dei dati: avvio AP

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant WIFI as ESP3DWifiClient
    participant SVC as ESP3DNetworkServices
    participant CMD as ESP3DCommands

    NET->>WIFI: startAP()
    WIFI->>WIFI: esp_wifi_init se non già eseguito
    WIFI->>WIFI: registra wifi_ap_event_handler
    WIFI->>WIFI: esp_netif_create_default_wifi_ap()
    WIFI->>WIFI: configura IP + server DHCP
    WIFI->>WIFI: esp_wifi_set_mode(AP)\nesp_wifi_set_config\nesp_wifi_start()
    WIFI->>WIFI: imposta hostname
    WIFI->>CMD: dispatch("Access Point SSID started…\n")
    WIFI->>SVC: begin()
```

---

## Interazione con ESP3DNetwork

`ESP3DWifiClient` non viene chiamato direttamente dalle schermate dell'applicazione né dalla logica CNC. Tutte le transizioni di modalità vengono richieste tramite `ESP3DNetwork::setMode()` o `ESP3DNetwork::setModeAsync()`. `networkTask` (Core 0, `ESP3DXNetwork`) interroga il modulo ogni 10 ms tramite `ESP3DXNetwork::handle()`.

```mermaid
graph LR
    settings["ESP3DSettings\nesp3d_radio_mode"]
    network["ESP3DNetwork\n.setMode()"]
    wificlient["ESP3DWifiClient"]
    sta["modalità STA\n.connect()"]
    ap["modalità AP\n.startAP()"]
    noradio["Nessuna radio\n.startNoRadioMode()"]

    settings -->|all'avvio| network
    network -->|WIFI_STA| wificlient
    network -->|WIFI_AP| wificlient
    network -->|NO_RADIO| noradio
    wificlient --> sta
    wificlient --> ap
```

`ESP3DXNetwork::handle()` monitora anche:
- `ESP3DWifiClient::hasLostIp()` — attiva il fallback AP se configurato
- `ESP3DWifiClient::needServicesRestart()` — riavvia i servizi di rete dopo il riacquisto dell'IP durante la riconnessione automatica

---

## Integrazione con i comandi ESP

Le impostazioni WiFi sono esposte tramite il sistema di comandi `[ESP...]` gestito da `ESP3DCommands`.

| Comando | Azione |
|---------|--------|
| `ESP100` | Ottieni/imposta SSID STA |
| `ESP101` | Ottieni/imposta password STA |
| `ESP102` | Ottieni/imposta modalità IP STA (DHCP / statico) |
| `ESP103` | Ottieni/imposta IP statico STA |
| `ESP104` | Ottieni/imposta gateway statico STA |
| `ESP105` | Ottieni/imposta netmask statica STA |
| `ESP106` | Ottieni/imposta DNS statico STA |
| `ESP107` | Ottieni/imposta SSID AP |
| `ESP108` | Ottieni/imposta password AP |
| `ESP111` | Ottieni l'indirizzo IP locale attuale |
| `ESP410` | Scansiona le reti WiFi disponibili (usata dalla schermata di scansione WiFi) |

---

## Vincoli di build

```mermaid
graph TB
    subgraph Mutually_Exclusive["Esclusione reciproca - limite hardware, nessuna PSRAM"]
        WIFI["ESP3D_WIFI_FEATURE\n(WiFi radio)"]
        BT["ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE\n(Bluetooth radio)"]
    end

    WIFI -.->|Non possono coesistere| BT

    subgraph WiFi_Role["Ruolo del trasporto WiFi"]
        WIFI --> REMOTE["Default build\nSERIAL or USB CNC + WiFi remote\nWebUI + SSDP ON"]
        WIFI --> SOCKET["SOCKET_CLIENT_SERVICE ON\nWiFi CNC via TCP\nWebUI + SSDP OFF"]
    end

    SOCKET -.->|sanity_check.cmake vieta| FORBIDDEN["SSDP_SERVICE\nWEBUI_SERVER\nWS_SERVER_SERVICE\nWS_CLIENT_SERVICE"]
```

**Regole principali (imposte da `cmake/sanity_check.cmake`):**

- `ESP3D_WIFI_FEATURE` e qualsiasi funzionalità Bluetooth sono **mutuamente esclusive**: senza PSRAM i due stack radio non possono coesistere.
- Quando `SOCKET_CLIENT_SERVICE` è ON (WiFi come trasporto CNC), `SSDP_SERVICE`, `WEBUI_SERVER`, `WS_SERVER_SERVICE` e `WS_CLIENT_SERVICE` sono **proibiti**.
- Il **`CMakeLists.txt` predefinito** ha `SOCKET_CLIENT_SERVICE` OFF, WebUI e SSDP ON: WiFi è il trasporto per l'accesso remoto mentre CNC funziona su seriale o seriale USB.

Vedi [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) §2–§4 per la matrice completa di compatibilità.

---

## Considerazioni sulla memoria

Lo stack WiFi è il maggiore consumatore di DRAM su questa piattaforma.

| Configurazione | Heap disponibile (circa) |
|---------------|--------------------------|
| WiFi attivo | ~75 KB |
| Modalità Bluetooth | ~10 KB (WiFi deve essere OFF) |
| WiFi + servizi pesanti sotto carico | Può scendere sotto 1 KB di blocco contiguo |

Decisioni di progettazione adottate per ridurre la pressione sulle allocazioni:

- `esp_wifi_init()` viene chiamato **una sola volta** al primo utilizzo e il driver viene **riutilizzato** nei cicli di disconnessione soft. `esp_wifi_deinit()` viene invocato solo da `deinit()` quando si abbandona completamente la modalità WiFi.
- I puntatori `esp_netif_t` di AP e STA vengono creati una volta sola e riutilizzati; solo `_wifiApPtr` viene distrutto in `stopAP()`. `_wifiStaPtr` persiste fino a `deinit()`.
- Le impostazioni WiFi vengono lette in buffer di char di dimensione fissa **allocati sullo stack** (max 65 byte), mai in `std::string` allocati sull'heap nei percorsi critici.
- `WIFI_STORAGE_RAM` viene impostato immediatamente dopo `esp_wifi_init()` per impedire al driver WiFi di salvare la configurazione nella memoria flash (riduce l'usura di scrittura e la latenza di inizializzazione).

Vedi [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — sottosezione *Serial CNC + WiFi remote — fragmentation playbook* — per l'analisi della frammentazione sotto carichi misti.

---

## Riepilogo

```mermaid
mindmap
  root((Modulo WiFi))
    Modalità STA
      connect
        FreeRTOS EventGroup
        timeout limitato a 45s
        max 10 tentativi
        un fallimento di autenticazione ferma i tentativi
        IP statico o DHCP
      disconnect
        arresto morbido, driver attivo
      deinit
        completa distruzione del driver
      userDisconnect
        disabilita la riconnessione automatica
    Modalità AP
      startAP
        variante gateway configMode
        la modalità limitata salta i servizi
        server DHCP gestito
      stopAP
        netif distrutto, driver mantenuto
    Segnalazione di stato
      connection_status osservabile
      Valori U T C ? A
      server_status protetto dall'output client
    Integrazione
      ESP3DNetwork orchestra le modalità
      ESP3DNetworkServices alla connessione
      osservabili UI di ESP3DValues
      ESP3DCommands ESP1xx
      letture NVS di ESP3DSettings
    Vincoli di build
      WiFi XOR Bluetooth
      SOCKET_CLIENT XOR WebUI
      riuso del driver tra le riconnessioni
      WIFI_STORAGE_RAM sempre impostato
```
