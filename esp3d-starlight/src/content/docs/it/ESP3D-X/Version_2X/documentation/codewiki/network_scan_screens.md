---
title: "Schermate di scansione della rete"
---

# Schermate di scansione della rete

## Introduzione

Il modulo delle **schermate di scansione della rete** fornisce tre schermate asincrone di scansione e selezione che permettono all'utente di scoprire e configurare gli endpoint di rete direttamente dal touchscreen della pulsantiera. Ogni schermata esegue la scansione di un diverso tipo di destinazione di rete, presenta i risultati in un elenco scorrevole e salva la scelta dell'utente in NVS prima di avviare una connessione.

| Schermata | File | Guardia di build | Destinazione |
|---|---|---|---|
| `wifiScanScreen` | `wifi_scan_screen.cpp` | `ESP3D_WIFI_FEATURE` | Access point WiFi (802.11) |
| `scanBTScreen` | `scan_bt_screen.cpp` | `ESP3D_BT_SERIAL_FEATURE \|\| ESP3D_BT_BLE_FEATURE` | Dispositivi Bluetooth Classic / BLE |
| `serverScanScreen` | `server_scan_screen.cpp` | `ESP3D_IP_CNC_CLIENT_FEATURE` | Server CNC discoverati tramite mDNS |

Tutte e tre le schermate condividono uno schema strutturale identico: una base `ListMenuScreen`, un task di scansione FreeRTOS che esegue al di fuori del thread LVGL, un timer di completamento interrogato periodicamente, un indicatore di caricamento e tre pulsanti virtuali (**Select / Refresh / Back**). Le sezioni seguenti descrivono l'architettura condivisa e poi documentano le specializzazioni di ciascuna schermata.

---

## Panoramica dell'architettura

```mermaid
graph TB
    subgraph UI_Framework["Framework UI (LVGL - Core 1)"]
        UM["UIManager"]
        GS["GenericScreen"]
        LMS["ListMenuScreen"]
        LMC["ListMenuComponent"]
        VBC["VirtualButtonsComponent"]
    end

    subgraph network_scan_screens["network_scan_screens (modulo corrente)"]
        WSS["wifiScanScreen\nwifi_scan_screen.cpp"]
        BTS["scanBTScreen\nscan_bt_screen.cpp"]
        SSS["serverScanScreen\nserver_scan_screen.cpp"]
    end

    subgraph Dependencies["Dipendenze esterne"]
        WIFI["ESP3DWifiClient\nesp3d_wifi_client.h"]
        BT_S["ESP3DBTSerialClient\nesp3d_bt_serial_client.h"]
        BT_B["ESP3DBTBleClient\nesp3d_bt_ble_client.h"]
        NET["ESP3DNetwork\nesp3d_network.h"]
        mDNS["ESP3DmDNS\nesp3d_mdns.h"]
        SOCK["ESP3DSocketClient\nesp3d_socket_client.h"]
        WS["ESP3DWebsocketClient\nesp3d_websocket_client.h"]
        SETT["ESP3DSettings\nesp3d_settings.h"]
        TRANS["ESP3DTranslationService"]
        INP["inputScreen"]
        MSG["messageBoxScreen"]
        CONN["connectionStatusScreen"]
    end

    LMS -->|estende| GS
    LMS -->|possiede| LMC
    GS -->|possiede| VBC
    GS -->|si registra con| UM

    WSS -->|istanzia| LMS
    BTS -->|istanzia| LMS
    SSS -->|istanzia| LMS

    WSS -->|scansiona tramite| WIFI
    WSS -->|controlla modalità| NET
    WSS -->|password tramite| INP
    WSS -->|si connette tramite| SOCK
    WSS -->|si connette tramite| WS
    WSS -->|naviga verso| CONN

    BTS -->|scansiona tramite| BT_S
    BTS -->|scansiona tramite| BT_B
    BTS -->|controlla la modalità| NET
    BTS -->|PIN tramite| INP

    SSS -->|rileva tramite| mDNS
    SSS -->|controlla la modalità| NET
    SSS -->|si connette tramite| SOCK
    SSS -->|si connette tramite| WS

    WSS -->|legge/scrive| SETT
    BTS -->|legge/scrive| SETT
    SSS -->|legge/scrive| SETT

    WSS -->|errori tramite| MSG
    BTS -->|errori tramite| MSG
    SSS -->|errori tramite| MSG

    WSS -->|i18n| TRANS
    BTS -->|i18n| TRANS
    SSS -->|i18n| TRANS
```

---

## Modello di ciclo di vita comune

Tutte e tre le schermate seguono lo stesso ciclo di vita, governato dai timer LVGL e dai task FreeRTOS.

```mermaid
sequenceDiagram
    participant Caller as Chiamante (ad es. settings_list_screen)
    participant create_X as create()
    participant LVGL as LVGL / UIManager
    participant Task as Task di scansione FreeRTOS
    participant Timer as scan_check_timer (250 ms)
    participant User as Utente

    Caller->>create_X: create()
    create_X->>create_X: convalida della modalità radio
    create_X->>LVGL: new ListMenuScreen(voce iniziale "loading")
    create_X->>LVGL: registerScreen(type, screen, prepareForDestruction) + callback onScreenDestroy
    create_X->>create_X: onScreenCreated()
    create_X->>LVGL: lv_timer 500 ms → start_xxx_scan()

    note over LVGL: Schermata visibile, spinner mostrato, pulsanti nascosti

    LVGL->>Task: esp3d_task_create_unpinned(scan_task)
    LVGL->>Timer: lv_timer_create(scan_check_timer_cb, 250ms)

    Task-->>Task: scansione bloccante (WiFi / BT / mDNS)
    Task-->>LVGL: scan_completed = true, vTaskDelete()

    Timer->>LVGL: scan_check_timer_cb viene attivato
    LVGL->>LVGL: destroy_loading_spinner(), riattiva i pulsanti
    LVGL->>LVGL: updateItemList(results), move_to_index(current)

    User->>LVGL: touch/encoder → seleziona elemento OPPURE premi il pulsante

    alt Elemento confermato (Select / touch)
        LVGL->>LVGL: salva in NVS
        LVGL->>LVGL: avvia la connessione
        LVGL->>LVGL: ESP3D_TRANSITION_START → cleanup_timer_cb
    else Aggiorna
        LVGL->>LVGL: start_xxx_scan() (svuota prima la cache)
    else Indietro
        LVGL->>LVGL: svuota la cache, ESP3D_TRANSITION_START → settings
    end

    LVGL->>LVGL: prepareForDestruction()
    LVGL->>LVGL: UIManager::unregisterScreen()
    LVGL->>LVGL: elimina l'istanza di ListMenuScreen
```

---

## Transizione tra schermate e protezione dalla distruzione

Tutte e tre le schermate usano un insieme coerente di macro per evitare double-free e condizioni di gara tra le callback LVGL e le transizioni di navigazione.

```mermaid
stateDiagram-v2
    [*] --> Created : "create()"
    Created --> Scanning : "onScreenCreated() + start_xxx_scan()"
    Scanning --> Displaying : "scan_check_timer_cb (scan_completed)"
    Displaying --> Confirming : l'utente seleziona la voce
    Confirming --> Destroying : "cleanup_timer_cb viene attivato - prepareForDestruction()"
    Displaying --> Destroying : "Pulsante Indietro - prepareForDestruction()"
    Scanning --> Error : "scan_result_valid=false - messageBoxScreen.show_error()"
    Error --> Destroying : l'utente conferma

    Destroying --> [*] : "onScreenDestroy (LV_EVENT_DELETE) - delete ListMenuScreen"
```

Protezioni chiave del ciclo di vita:

| Variabile | Scopo |
|---|---|
| `is_prepared_for_destruction_` | Impostata da `prepareForDestruction()`; impedisce la re-entrata tramite `ESP3D_PREPARE_DESTRUCTION_GUARD` |
| `cleanup_executed_` | Impedisce che il corpo della pulizia venga eseguito più di una volta |
| `transition_timer` | Cambio di schermata ritardato; distrutto da `cleanup_timer_cb` prima che la schermata successiva venga creata |
| `cleanup_timer` | Colma il divario tra il rilascio del pulsante e la distruzione; creato da `ESP3D_TRANSITION_START` |

---

## Dipendenze dei componenti

```mermaid
graph LR
    subgraph network_scan_screens
        WSS["wifiScanScreen"]
        BTS["scanBTScreen"]
        SSS["serverScanScreen"]
    end

    subgraph screen_base_infrastructure
        LMS["ListMenuScreen"]
        GS["GenericScreen"]
        LMC["ListMenuComponent"]
        VBC["VirtualButtonsComponent"]
    end

    subgraph modal_dialog_screens
        INP["inputScreen"]
        MSG["messageBoxScreen"]
    end

    subgraph connection_status_screen
        CONN["connectionStatusScreen"]
    end

    WSS --> LMS
    BTS --> LMS
    SSS --> LMS
    LMS --> GS
    LMS --> LMC
    GS --> VBC

    WSS --> INP
    BTS --> INP
    WSS --> MSG
    BTS --> MSG
    SSS --> MSG
    WSS --> CONN
```

> Vedi [screen_base_infrastructure](screen_base_infrastructure.md) per `ListMenuScreen`, `GenericScreen`, `ListMenuComponent` e `VirtualButtonsComponent`.
>
> Vedi [modal_dialog_screens](modal_dialog_screens.md) per `inputScreen` e `messageBoxScreen`.
>
> Vedi [connection_status_screen](connection_status_screen.md) per la schermata di stato post-connessione usata dopo la conferma delle credenziali WiFi.

---

## Strutture dati

Ogni schermata definisce un `struct` privato che contiene i dati per singolo elemento. Lo struct viene passato in modo generico tramite l'API per gli elementi basata su `void*` di `ListMenuComponent`; la callback di visualizzazione lo riconverte nel tipo concreto.

```mermaid
classDiagram
    class WifiApInfo {
        +string ssid
        +string signal_str
        +int32_t signal
        +bool is_protected
    }

    class BTDeviceInfo {
        +string address
        +string display
        +string signal_strength
    }

    class ServerInfo {
        +string hostname
        +string ip_addr
        +string port_str
        +uint32_t port_num
        +bool found
    }
```

`ServerInfo::found` (a14) è `false` per il server salvato aggiunto all'elenco, anche se non ha risposto alla scansione mDNS.

---

## Infrastruttura condivisa per la scansione asincrona

Il flusso di dati seguente è identico in tutte e tre le schermate. Differiscono solo la chiamata API bloccante e il tipo di risultato.

```mermaid
flowchart TD
    subgraph LVGL_Thread["Thread LVGL (Core 1)"]
        A["start_xxx_scan()"] --> B["Svuota elenco\nAggiorna titolo in Scansione"]
        B --> C["create_loading_spinner\nNascondi tutti e 3 i pulsanti"]
        C --> D["esp3d_task_create_unpinned\n(xxx_scan_task, stack 4096 B)"]
        D --> E["lv_timer_create\n(scan_check_timer_cb, 250 ms)"]
        E --> F{Scansione completata?}
        F -->|No - tick successivo| F
        F -->|Sì| G["stop_xxx_scan\ndestroy_loading_spinner\nMostra tutti e 3 i pulsanti"]
        G --> H["updateItemList(results)\nmove_to_index(current_config)"]
    end

    subgraph FreeRTOS_Task["Task FreeRTOS (non vincolato)"]
        T["API di scansione bloccante\nesp_wifi_scan_start\nbtClient.scan\nesp3dmDNS.servicesScan"] --> R["Costruzione del vettore locale dei risultati\nSpostamento nello storage statico"]
        R --> S["scan_completed = true\nvTaskDelete(nullptr)"]
    end

    D -.->|crea| T
    S -.->|flag interrogato da| F
```

### Sicurezza della memoria

Tutti i task di scansione proteggono la crescita del vettore dei risultati da `std::bad_alloc`. In caso di fallimento dell'allocazione il ciclo si interrompe e vengono mostrate le voci raccolte fino a quel momento. `ListMenuScreen` viene creato con `new (std::nothrow)` e convalidato prima della registrazione presso `UIManager`; un risultato nullo lascia invariata la schermata precedente.

```cpp
// Pattern used in all three scan tasks:
try {
    local_xxx.emplace_back(...);
} catch (const std::exception &e) {
    esp3d_log_e("OOM: %s — keeping %d entries", e.what(), local_xxx.size());
    break;
}
```

---

## Disposizione dei pulsanti

Tutte e tre le schermate usano la stessa configurazione a tre pulsanti.

```
┌──────────┬──────────┬──────────┐
│  Select  │ Refresh  │   Back   │
│ (ok_b)   │(refresh_b│ (back_b) │
│ Button 0 │ Button 1 │ Button 2 │
└──────────┴──────────┴──────────┘
```

| Pulsante | Suono alla pressione | Azione al rilascio |
|---|---|---|
| 0 – Seleziona | `ESP3D_SELECTION_BEEP` | Invoca `onXxxItemClick` per l'elemento con il focus |
| 1 – Aggiorna | `ESP3D_SELECTION_BEEP` | Svuota la cache, riesegue la scansione |
| 2 – Indietro | `ESP3D_BACK_BEEP` | Svuota la cache, transizione a `settings` |

Tutti e tre i pulsanti vengono nascosti tramite `show_button(N, false)` durante la scansione attiva e ripristinati in `destroy_loading_spinner()`.

---

## Schermata di scansione WiFi (`wifiScanScreen`)

### Scopo

Esegue la scansione dei punti di accesso 802.11 visibili, li mostra ordinati per intensità del segnale (in ordine decrescente) e consente all'utente di connettersi selezionando un AP. Le reti protette mostrano una richiesta di password tramite `inputScreen`.

### Supporto delle modalità radio

La schermata protegge la creazione con un controllo della modalità radio. Gestisce tre distinti stati del driver WiFi al momento della scansione:

| Modalità radio | Stato del driver alla scansione | Comportamento |
|---|---|---|
| `wifi_sta` | STA in esecuzione | `esp_wifi_scan_start()` viene eseguito direttamente |
| `wifi_ap_config` | Solo AP (`WIFI_MODE_AP`) | Passa temporaneamente a `WIFI_MODE_APSTA`; ripristina `WIFI_MODE_AP` dopo la scansione |
| Qualsiasi (SSID vuoto / non inizializzato) | Arrestato o non inizializzato | Intera `esp_wifi_init()` + `set_mode(STA)` + `start()`; distrutta dopo la scansione |

### Disposizione degli elementi dell'elenco

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  MyNetwork                          75%  [lock]     │
│      OpenNetwork                        60%             │
│      AnotherAP                          30%  [lock]     │
└─────────────────────────────────────────────────────────┘
  ↑                                        ↑    ↑
  LV_SYMBOL_OK (active SSID)          signal  lock icon
```

- **SSID attivo** (corrisponde al valore NVS `esp3d_sta_ssid`): mostrato con `LV_SYMBOL_OK` in `ESP3D_INDICATOR_SUCCESS_COLOR`
- **Icona di lucchetto** (`ESP3D_SYMBOL_LOCK`): mostrata quando `authmode != WIFI_AUTH_OPEN`
- Gli SSID lunghi vengono troncati con `LV_LABEL_LONG_DOT`; la larghezza dell'etichetta viene ridotta dinamicamente quando sono presenti la percentuale di segnale e/o l'icona di lucchetto

### Flusso di selezione e credenziali

```mermaid
flowchart TD
    A[L'utente seleziona l'AP] --> B{Protetta?}
    B -->|No| C[Scrive la SSID in NVS\nCancella la password in NVS]
    B -->|Sì| D[Salva l'indice della selezione dell'elenco\nLegge la password corrente da NVS]
    D --> E["inputScreen::show_text_input\n(Annulla torna a wifi_scan)"]
    E -->|onPasswordOK| F[Scrive la SSID + la password in NVS]
    C --> G["Scrive esp3d_radio_mode = wifi_sta\nsetModeAsync(wifi_sta)"]
    F --> G
    G --> H["Naviga verso connectionStatusScreen\n(return_screen = settings,\nopen_server_scan_when_connected = true)"]
```

`open_server_scan_when_connected` (a14): una volta che il WiFi si connette, la schermata di stato della connessione passa alla schermata di scansione del server quando l'output è un client CNC con IP WiFi e non è ancora stato salvato alcun indirizzo del server, così la configurazione del WiFi continua con la scelta del server.

**Inserimento manuale (a14).** La prima riga dell'elenco è sempre una voce "Inserimento manuale" (`APInfo::is_manual`), per un SSID nascosto o un access point che la scansione non rileva. OK apre un campo di testo precompilato con l'SSID salvato; `onManualSsidOK()` salva l'SSID come fa una selezione dall'elenco, poi `scheduleManualPasswordInput()` apre il campo della password tramite un timer breve quando la schermata torna disponibile (una password vuota è accettata: la sicurezza di un SSID digitato è sconosciuta). La fine del flusso è la stessa di un AP elencato. Annulla in qualsiasi fase riporta ai risultati della scansione senza salvare.

> `setModeAsync()` viene usato al posto della `setMode()` sincrona per evitare di bloccare il task LVGL per la durata della riconnessione WiFi (`xEventGroupWaitBits(portMAX_DELAY)`, fino a 10 tentativi).

### Cache dei risultati della scansione

`scanned_aps_` viene **conservato** durante il passaggio a `inputScreen`, così l'elenco viene ripristinato immediatamente quando si annulla. L'indice `saved_selection_` riporta l'evidenziazione sull'elemento precedentemente selezionato. La cache viene svuotata solo con **Aggiorna** o **Indietro**.

### Chiavi NVS scritte

| Indice dell'impostazione | Valore scritto |
|---|---|
| `esp3d_sta_ssid` | SSID dell'AP selezionato |
| `esp3d_sta_password` | Password (vuota per le reti aperte) |
| `esp3d_radio_mode` | `wifi_sta` (garantisce che `begin()` si connetta automaticamente al prossimo avvio) |

### Task di scansione

```mermaid
flowchart LR
    T["wifi_scan_task\n(FreeRTOS, non vincolato)"] --> S["esp_wifi_scan_start\n(in blocco, max 15 AP)"]
    S --> G["esp_wifi_scan_get_ap_records\nesp_wifi_clear_ap_list"]
    G --> F["Filtro: getSignal > 0\nOrdinamento: decrescente per RSSI numerico"]
    F --> C["scanned_aps_ = std::move(local_aps)"]
    C --> R["Ripristino WIFI_MODE_AP se scan_was_ap_config\nArresto/deinizializzazione driver se scan_started_driver"]
    R --> D["scan_completed = true\nvTaskDelete"]
```

---

## Schermata di scansione Bluetooth (`scanBTScreen`)

### Scopo

Esegue la scansione dei dispositivi Bluetooth Classic (SPP) o BLE (GATT) vicini e consente all'utente di selezionarne uno come host CNC. BT Classic richiede una conferma del PIN (vuoto = `SEC_NONE`); BLE si connette direttamente usando il meccanismo di pairing proprio dello stack.

Il ritorno alla schermata delle impostazioni dalla scansione BT è racchiuso in `try` / `catch` (a14): un'eccezione in `createScreen()` viene registrata nel log invece di terminare l'esecuzione. Ogni voce registra il proprio `signal_strength`.

### Timer di conto alla rovescia

Poiché la scansione BT ha una durata massima nota (restituita da `getScanMaxDuration()`), l'etichetta dello spinner mostra un conto alla rovescia in tempo reale. Ogni tick di `scan_check_timer_cb` ricalcola i secondi rimanenti da `(scan_max_duration - elapsed_ms) / 1000` e aggiorna l'etichetta.

### Layout delle voci dell'elenco

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  None                                               │
│ [✓]  FluidNC CNC  (currently connected, inserted)       │
│      Printer001                                  88%    │
│      OtherDevice                                 45%    │
└─────────────────────────────────────────────────────────┘
```

- **Nessuno** (MAC `00:00:00:00:00:00`): sempre in prima posizione; non seleziona alcun host
- **Dispositivo attualmente connesso**: se assente dai risultati della scansione, viene inserito in posizione 1 senza percentuale di segnale
- I dispositivi il cui nome è vuoto dopo `str_trim` vengono scartati dall'insieme dei risultati

### Flusso PIN BT Classic

```mermaid
flowchart TD
    A[L'utente seleziona il dispositivo BT Classic] --> B[Salva selected_index_\nMemorizza pending_address_ e pending_name_]
    B --> C["Legge il PIN corrente da NVS\ninputScreen::show_pin_input\n(allow_empty=true significa SEC_NONE)"]
    C -->|onBtPinOK| D[Scrive il PIN in NVS\nScrive l'indirizzo MAC in NVS]
    D --> E["btSerialClient.clearBondedDevices\nbtSerialClient.connect"]
    E --> F["Apre le impostazioni\ntramite lv_timer 100 ms"]
    C -->|Annulla| G[Ripristina saved_selection_\nTorna all'elenco scan_bt]
```

### Flusso BLE

La selezione BLE salva immediatamente l'indirizzo e chiama `btBleClient.connect()`. Non viene mostrata alcuna schermata secondaria. `refresh_visible_items()` aggiorna direttamente nell'elenco esistente il marcatore del dispositivo attivo.

### Inserimento manuale (a14)

Subito dopo "Nessuno", l'elenco contiene una voce "Inserimento manuale" (sentinella dell'indirizzo `MANUAL_ENTRY_ADDRESS = "manual"`, mai un indirizzo BT valido), per un host che la scansione non trova. `openManualAddressInput()` apre un campo di testo precompilato con l'host salvato; `validateBTAddress` accetta `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF` o `AABBCCDDEEFF` (qualsiasi maiuscolo/minuscolo) e rifiuta tutto il resto (bip di errore). `onManualAddressOK()` mantiene il nome salvato quando l'indirizzo è quello salvato (`manualHostName()`), poi: **BLE** salva l'indirizzo e si connette, come per un dispositivo elencato; **BT Serial** imposta `manual_pin_pending_` e apre il campo di inserimento del PIN, quindi salva indirizzo + PIN e si connette. Annullando in qualsiasi passaggio si torna alla scansione senza salvare. L'indirizzo dell'host salvato è modificabile anche dall'elenco delle impostazioni ("BT Host Address").

### Chiavi NVS scritte

| Modalità | Indice dell'impostazione | Valore |
|---|---|---|
| BT Serial | `esp3d_btserial_address` | Stringa dell'indirizzo MAC |
| BT Serial | `esp3d_btserial_pin` | Stringa del PIN (vuota = `SEC_NONE`) |
| BT BLE | `esp3d_btble_address` | Stringa dell'indirizzo MAC |

### Attività di scansione

```mermaid
flowchart LR
    T["bt_scan_task\n(FreeRTOS, non vincolato)"] --> S["btSerialClient.scan\no btBleClient.scan\n(bloccante)"]
    S --> F["Filtro: nome non vuoto dopo il trim\nOrdinamento: RSSI decrescente"]
    F --> A["Antepone None\nInserisce il dispositivo connesso in pos 1 se non presente nei risultati"]
    A --> C["scanned_devices_ = std::move(local_devices)"]
    C --> D["scan_completed = true\nvTaskDelete"]
```

---

## Schermata di scansione del server (`serverScanScreen`)

### Scopo

Individua i server CNC nella LAN tramite il service discovery mDNS. Il tipo di servizio mDNS viene selezionato in fase di build:

- `ESP3D_SOCKET_CLIENT_FEATURE` → interroga `_telnet._tcp`
- `ESP3D_WS_CLIENT_SERVICE_FEATURE` → interroga `_ws._tcp`

L'utente seleziona un server individuato; il suo indirizzo IPv4 e la porta risolti vengono salvati in NVS e viene avviata una connessione.

### Layout dell'elemento dell'elenco

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  fluidnc.local                                23    │
│      grblhal-machine.local                        80    │
└─────────────────────────────────────────────────────────┘
  ↑                                                  ↑
  hostname (mDNS service name)                    port
```

- **Server attivo**: `LV_SYMBOL_OK` quando sia l'IP sia la porta corrispondono a `esp3d_socket_client_address` / `esp3d_socket_client_port`
- **Server salvato che non risponde (a14)**: quando un server è salvato ma non è presente nei risultati della scansione, viene comunque aggiunto in cima all'elenco, con il suo IP come nome, così l'utente vede ciò che è configurato e può confermarlo o sostituirlo. La sua riga mostra `LV_SYMBOL_WARNING` (colore di avviso) al posto della spunta e la sua etichetta è attenuata con `LV_OPA_50` (opacità invece del colore, poiché lo stile di selezione dell'elenco sovrascrive i colori del testo dei figli, non l'opacità)
- La porta è allineata a destra; l'hostname viene troncato con `LV_LABEL_LONG_DOT` se necessario

### Flusso di selezione

```mermaid
flowchart TD
    A[L'utente seleziona il server] --> B["Scrive ip_addr in\nesp3d_socket_client_address"]
    B --> C["Scrive port_num in\nesp3d_socket_client_port"]
    C --> D{Già connesso\nalla stessa IP:porta?}
    D -->|Sì| E["Salta connect()\nper evitare la race condition TLSF/lwIP"]
    D -->|No| F["esp3dSocketClient.connect()\noppure esp3dWebsocketClient.connect()"]
    E --> G["ESP3D_TRANSITION_START\nvai alle impostazioni"]
    F --> G
```

**Inserimento manuale (a14).** La prima riga è sempre una voce "Inserimento manuale" (`is_manual`), per un server senza mDNS (ad es. un semplice server Telnet). Apre il campo di inserimento dell'indirizzo (precompilato con l'indirizzo salvato), poi — `manual_port_pending_`, indirizzo conservato in `manual_address_` — il campo della porta (1–65535, precompilato con la porta salvata). Entrambi vengono salvati e la pulsantiera si connette come per un server elencato, quindi la schermata torna alle impostazioni. Annullando in qualsiasi passaggio si ritorna ai risultati della scansione senza salvare.

> La protezione relativa alla connessione già attiva evita un crash noto: chiamare `connect()` su un socket attivo provoca `closeSocket()` mentre lwIP potrebbe essere impegnato nella consegna dei pacchetti. Questo corrompe i puntatori dei blocchi liberi di TLSF e causa un'eccezione `StoreProhibited` qualche secondo dopo.

### Chiavi NVS scritte

| Indice dell'impostazione | Valore |
|---|---|
| `esp3d_socket_client_address` | Stringa IPv4 risolta |
| `esp3d_socket_client_port` | Numero di porta (uint32) |

### Attività di scansione

```mermaid
flowchart LR
    T["server_scan_task\n(FreeRTOS, non vincolato)"] --> M["esp3dmDNS.servicesScan\n(_telnet o _ws, _tcp)\nbloccante ~3 s"]
    M --> I["Itera i record\nEstrai il primo IPv4 da mdns_ip_addr_t\nip4addr_ntoa e copia subito"]
    I --> C["scanned_servers_ = std::move(local_servers)"]
    C --> D["scan_completed = true\nvTaskDelete"]
```

> `ip4addr_ntoa` restituisce un puntatore a un buffer statico. La stringa deve essere copiata in una `std::string` immediatamente per evitare bug da puntatori obsoleti.

---

## Flusso dei dati della configurazione completa della connessione

```mermaid
flowchart TD
    Start([Schermata impostazioni\nl'utente tocca la voce di rete]) --> Open["apre schermata di scansione\ncreate()"]
    Open --> Scan["Avvio attività di scansione asincrona\n(500 ms di ritardo)"]
    Scan --> List["Risultati mostrati\nin elenco scorrevole"]
    List --> Select[L'utente seleziona un elemento]
    Select --> Sub{Servono le credenziali?}
    Sub -->|WiFi protetto| PW["inputScreen: password WiFi\n(input di testo)"]
    Sub -->|BT Classic| PIN["inputScreen: PIN\n(numerico, allow_empty)"]
    Sub -->|WiFi aperto / BLE / Server| NVS[Scrittura diretta su NVS]
    PW -->|onPasswordOK| NVS
    PIN -->|onBtPinOK| NVS
    NVS --> Connect["Avvia connessione\nsetModeAsync / btClient.connect\no socketClient.connect"]
    Connect --> Nav{Vai a}
    Nav -->|WiFi| ConnStatus["connectionStatusScreen\nreturn_screen = settings"]
    Nav -->|BT seriale| SettingsScreen[schermata impostazioni]
    Nav -->|BT BLE| ScanRefresh["Aggiorna elenco in loco\nresta su scan_bt"]
    Nav -->|Server| SettingsScreen
```

---

## Integrazione nel sistema di schermate

```mermaid
graph TB
    subgraph common_screens
        SBI["infrastruttura_base_delle_schermate\nListMenuScreen, GenericScreen"]
        MDS["schermate_della_dialoghi_modali\ninputScreen, messageBoxScreen"]
        CSS["schermata_stato_connessione"]
        SLS["schermate_di_selezione_delle_impostazioni"]
        NSS["schermate_scansione_rete\nmodulo corrente"]
        SYS["schermate_ciclo_di_vita_del_sistema"]
    end

    CNC["condivisioni_cnc\nschermata_dell'elenco_impostazioni"] -->|apre| NSS
    NSS -->|torna a| CNC
    NSS -->|usa| SBI
    NSS -->|usa| MDS
    NSS -->|usa| CSS
```

**Punti di ingresso** da `settings_list_screen.cpp`:

| Handler | Schermata aperta |
|---|---|
| `onWifiSSIDClick` / `onForgetWifiClick` | `wifiScanScreen::create()` |
| Selezione host BT / `onForgetBTHostClick` | `scanBTScreen::create()` |
| `onServerAddressClick` | `serverScanScreen::create()` |

---

## Vincoli ESP32

| Criticità | Mitigazione |
|---|---|
| **Regola del single-thread di LVGL** | Tutte le chiamate di scansione bloccanti vengono eseguite in task FreeRTOS dedicati; gli oggetti LVGL vengono toccati solo dalla callback del timer di controllo da 250 ms eseguita sul Core 1 |
| **Frammentazione della RAM** | I vettori dei risultati usano `emplace_back` con `try/catch`; `shrink_to_fit()` dopo la cancellazione; `ListMenuScreen` usa `new (std::nothrow)` |
| **Diagnostica dell'heap** | Ogni `create()`, `prepareForDestruction()` e `onScreenDestroy()` registra `esp_get_free_heap_size()` |
| **Dimensione dello stack** | Tutti e tre i task di scansione usano 4096 byte di stack tramite `esp3d_task_create_unpinned` |
| **Stato del driver WiFi** | `wifiScanScreen` gestisce tre stati del driver: STA in esecuzione, solo AP (workaround APSTA durante la scansione) e non inizializzato (init + avvio completi, distrutto dopo la scansione) |
| **Crash da doppia connessione** | `serverScanScreen` controlla `isConnected() && same IP:port` prima di chiamare `connect()` per evitare una race condition nota nell'allocator TLSF/lwIP |
| **Mutua esclusione WiFi / BT** | Entrambi non possono essere attivi simultaneamente su questa scheda; il controllo della modalità radio in `create()` impedisce l'apertura della schermata di scansione sbagliata |

## Documentazione correlata

- [screen_base_infrastructure](screen_base_infrastructure.md) — `ListMenuScreen`, `GenericScreen`, `ListMenuComponent`, `VirtualButtonsComponent`
- [modal_dialog_screens](modal_dialog_screens.md) — `inputScreen` (inserimento password / PIN) e `messageBoxScreen` (finestre di dialogo di errore)
- [connection_status_screen](connection_status_screen.md) — schermata di stato successiva alla connessione WiFi, con spinner di connessione e nuovo tentativo in caso di autenticazione non riuscita
- [screens_architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — progettazione complessiva del sistema di schermate e `UIManager`
- [screen_transitions_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — pattern di transizione sicuro basato su timer (`ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY`)
- [connection_management](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — ciclo di vita del trasporto, modalità radio e stati della connessione
- [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — esclusioni nella build tra WiFi e BT e budget di RAM
- [`docs/features/mdns.md`](mdns.md) — servizi registrati tramite mDNS (rilevante per `serverScanScreen`)
- [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — frammentazione dell'heap, allocazione della RAM tra WiFi e BT
