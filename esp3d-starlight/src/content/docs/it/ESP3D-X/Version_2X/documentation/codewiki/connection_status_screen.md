---
title: "Schermata di stato della connessione"
---

# Schermata di stato della connessione

## Introduzione

La **schermata di stato della connessione** è un componente UI LVGL a schermo intero che offre una visibilità interattiva in tempo reale sul collegamento di trasporto CNC attivo — che sia WiFi (STA), Bluetooth Classic (SPP), Bluetooth BLE (GATT), Seriale/UART, Seriale USB, TCP Socket o WebSocket. È il centro diagnostico a cui l'utente ricorre quando una connessione fallisce, si blocca o deve essere gestita manualmente.

A differenza del widget compatto `ConnectionStatusComponent` incorporato nelle schermate operative, questa è una schermata modale *dedicata* che espone l'intero ciclo di vita della connessione: un'intestazione codificata a colori, i dettagli del protocollo, le informazioni sul dispositivo e pulsanti di azione contestuali che si adattano allo stato preciso della connessione riportato dal livello di trasporto.

**File sorgente:**
- `main/display/screens/connection_status_screen.h`
- `main/display/screens/connection_status_screen.cpp`

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "Livello UI - LVGL / Core 1"
        CSS["connectionStatusScreen\n(namespace)"]
        GS["GenericScreen\n(base)"]
        VBC["VirtualButtonsComponent\n(3 pulsanti)"]
        IS["inputScreen\n(inserimento PIN / password)"]
    end

    subgraph "Sistema dei valori"
        EV["ESP3DValues\n(store osservabile)"]
        CS_IDX["connection_status\n(char di trasporto)"]
        SS_IDX["server_status\n(char del server)"]
        SOC_IDX["socket_server_status\n(facoltativo)"]
    end

    subgraph "Client di trasporto - attività in background"
        WiFi["ESP3DWifiClient\n(WiFi STA)"]
        BTS["ESP3DBTSerialClient\n(BT Classic SPP)"]
        BTLE["ESP3DBTBleClient\n(BT BLE GATT)"]
        SER["ESP3DSerialClient\n(UART)"]
        SOC["ESP3DSocketClient\n(TCP)"]
        WSC["ESP3DWebsocketClient\n(WebSocket)"]
    end

    subgraph "UIManager"
        UM["UIManager\n(registro delle schermate)"]
    end

    CSS -->|"possiede"| GS
    GS -->|"possiede"| VBC
    CSS -->|"sottoscrive"| CS_IDX
    CSS -->|"sottoscrive"| SS_IDX
    CSS -->|"sottoscrive (facoltativo)"| SOC_IDX
    CS_IDX --> EV
    SS_IDX --> EV
    SOC_IDX --> EV
    EV -->|"callback\n(task LVGL)"| CSS
    CSS -->|"registra"| UM
    CSS -->|"inoltra a"| WiFi
    CSS -->|"inoltra a"| BTS
    CSS -->|"inoltra a"| BTLE
    CSS -->|"inoltra a"| SER
    CSS -->|"inoltra a"| SOC
    CSS -->|"inoltra a"| WSC
    CSS -->|"navigate a\n(se autenticazione non riuscita)"| IS
```

La schermata segue gli stessi pattern di ciclo di vita di `firmware_status_screen` — stato statico a livello di modulo, transizioni basate su timer, guardia `prepareForDestruction()` e registrazione in UIManager — quindi gli sviluppatori già familiarizzati con quella schermata possono muoversi in questa immediatamente. Vedi [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) per la descrizione generale del sistema di schermate.

---

## Protocollo del carattere di stato

Il modello di connessione utilizza un singolo `char` per livello logico, pubblicato tramite `ESP3DValues`. Vedi [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) per la definizione completa del protocollo.

| Char | Significato | Token del colore della barra del titolo |
|------|---------|-----------------------|
| `C`  | Connesso (trasporto o server completamente stabilito) | `ESP3D_ACCENT_SELECT_COLOR` (verde) |
| `R`  | Sola lettura / Passivo (connesso ma controllo CNC limitato) | `ESP3D_ACCENT_ACTION_COLOR` (arancione) |
| `T`  | Connessione (in corso, spinner visualizzato) | `ESP3D_ACCENT_ACTIVE_COLOR` (blu) |
| `A`  | Autenticazione non riuscita (PIN / password errati) | `ESP3D_ACCENT_ACTION_COLOR` (arancione) |
| `.`  | Radio/trasporto disattivato (nessun tentativo di connessione) | `ESP3D_DISABLED_COLOR` (grigio) |
| `?`  | Disconnesso / sconosciuto | `ESP3D_ACCENT_ALERT_COLOR` (rosso) |

Vengono monitorati simultaneamente due indici di stato indipendenti:

- **`connection_status`** → `transport_char_`: stato del *livello di trasporto* (associazione WiFi, collegamento BT, prontezza della seriale).
- **`server_status`** → `server_char_`: stato della connessione al *server CNC* sopra tale trasporto (peer del socket TCP, handshake WebSocket). Ha significato solo quando il client di output è un client socket o WebSocket.

Il carattere di stato **visualizzato** viene calcolato da `computeDisplayChar()`, che replica la stessa logica utilizzata da `ConnectionStatusComponent::compute_display_state()` integrato:

```mermaid
flowchart LR
    A{transport_char_?}
    A -- "≠ 'C'" --> B["display = transport_char_"]
    A -- "== 'C'" --> C{server_char_?}
    C -- "'?'" --> D["display = 'T'\nWiFi up, CNC connecting"]
    C -- "altro" --> E["display = server_char_"]
```

Ciò garantisce che, quando il WiFi è connesso ma il peer TCP/WS non ha ancora risposto, il display mostri correttamente "Connessione in corso" (blu, spinner) anziché l'ingannevole "Connesso" dato solo dal livello di trasporto.

---

## Layout dei componenti

```mermaid
graph TD
    Screen["lv_screen\n(display completo)"]
    Container["Contenitore GenericScreen\n(rotabile)"]
    TitleSection["Barra del titolo\n(colore: getStatusColor())"]
    Icon["Icona status_s\n(a sinistra del titolo)"]
    TitleLabel["Etichetta del testo di stato\n(Connesso / Connessione / ...)"]
    ContentBox["Area contenuti\n(flex a colonna)"]
    TransportLabel["Etichetta trasporto\n(Socket-TCP / Bluetooth / seriale)"]
    NetworkLabel["WiFi: etichetta SSID\n(solo modalità WiFi, colore distinto)"]
    DetailLabel["Etichetta informazioni sul dispositivo\n(host:porta / nome+MAC BT / baud rate)"]
    SocketLabel["Stato del server Socket\n(solo ESP3D_SOCKET_SERVER_FEATURE)"]
    Spinner["Spinner LVGL\n(mostrato quando display == 'T')"]
    VButtons["VirtualButtonsComponent\n(3 pulsanti)"]

    Screen --> Container
    Container --> TitleSection
    TitleSection --> Icon
    TitleSection --> TitleLabel
    Container --> ContentBox
    ContentBox --> TransportLabel
    ContentBox --> NetworkLabel
    ContentBox --> DetailLabel
    ContentBox --> SocketLabel
    ContentBox --> Spinner
    Container --> VButtons
```

L'area dei contenuti usa LVGL `LV_FLEX_FLOW_COLUMN` con allineamento centrale. Lo spinner viene sempre creato nella colonna ma nascosto tramite `LV_OBJ_FLAG_HIDDEN` quando non si è nello stato di connessione, evitando il sovraccarico dovuto a creazione/eliminazione di oggetti all'interno delle callback.

---

## Layout dei pulsanti e macchina a stati

I tre pulsanti virtuali sono posizionati a **sinistra / al centro / a destra** e la loro icona e il loro stato di abilitazione vengono ricalcolati a ogni callback di sottoscrizione tramite `updateButtonsForStatus()`.

### Pulsante 0 — Azione di trasporto (sinistra)

Controlla il *livello di trasporto*: associazione WiFi, collegamento BT, apertura/chiusura della seriale.

```mermaid
stateDiagram-v2
    [*] --> Disconnected : transport_char_ == '?'
    [*] --> Connected : transport_char_ == 'C'
    [*] --> Connecting : transport_char_ == 'T'
    [*] --> AuthFailed : transport_char_ == 'A'

    Disconnected --> Connecting : pressione → connect()
    Connected --> Disconnected : pressione → disconnect()
    AuthFailed --> InputScreen : pressione → apre l'inserimento della password o del PIN
    Connecting --> Connecting : pulsante disabilitato - nessuna interruzione
```

**Mappatura delle icone per tipo di trasporto:**

| Trasporto | stato `?` | stato `C` | stato `T` | stato `A` |
|-----------|-----------|-----------|-----------|-----------|
| WiFi STA | `wifi_s` (attivo) | `no_wifi_s` | `wifi_s` (disattivato) | `unlock_b` |
| BT Classic | `connect_bt_b` | `disconnect_bt_b` | `connect_bt_b` (disattivato) | `unlock_b` |
| BT BLE | `connect_bt_b` | `disconnect_bt_b` | `connect_bt_b` (disattivato) | `unlock_b` |
| Seriale / UART | `serial_m` | `disconnect_serial_m` | `serial_m` (disattivato) | — |
| UART Ext | `ext_module_m` | `disconnect_ext_module_m` | `ext_module_m` (disattivato) | — |

### Pulsante 1 — Azione server (centro)

Presente solo in configurazioni di build specifiche. Il comportamento dipende dai flag di funzionalità attivi:

- **WiFi + Socket Client o WebSocket Client** (`ESP3D_SOCKET_CLIENT_FEATURE` o `ESP3D_WS_CLIENT_SERVICE_FEATURE`): controlla la connessione TCP/WS verso l'host CNC. Nascosto quando il client di output attivo non è un client CNC basato su IP.
- **Seriale / UART (niente BT, niente socket WiFi)**: mostra un pulsante "aggiorna i comandi di inizializzazione", visibile solo quando il trasporto è connesso.
- **Build BT**: sempre nascosto (host BT = server, singolo livello di connessione, nessun controllo server separato).
- **grblHAL, output seriale / USB + modalità MPG** (`isMpgTokenControlAvailable()`, qualsiasi build, ha la precedenza sul pulsante di aggiornamento): controllo manuale del token MPG (2026-12-02). `give_token_b` quando la pulsantiera detiene il token (`server_char_ == 'C'`): premi → `releaseMpgToken()` invia `0x8B`, grblHAL riporta `|MPG:0`, la pulsantiera passa in sola lettura (`R`, `read_only_s`) e **non** richiede di nuovo il token, così altri mittenti (WebUI) ottengono il controllo. `take_token_b` quando è in sola lettura o il token è stato restituito: premi → `takeMpgToken()`, la macchina a stati PASSIVE invia `0x8B`. Nascosto quando il trasporto non è connesso; `take_token_b` disattivato quando il server non è pronto. Anche il pulsante di sinistra (disconnessione seriale) restituisce il token quando la pulsantiera lo detiene (`onUserDisconnect()` + `writeRawNow(0x8B)` prima di `disconnect()`). Il rilascio viene rifiutato (bip di errore) a meno che la pulsantiera non sia ACTIVE e la macchina sia `Idle` o `Alarm`. Non persistito: all'avvio la pulsantiera prende il token come prima. Vedi [grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md) §4.5.
- **Flusso automatico del token in grblHAL** (2026-12-02): il token viene anche restituito dopo `esp3d_mpg_idle_release` secondi senza un comando della pulsantiera (predefinito 30, 0 = mai) e ripreso dal successivo comando normale della pulsantiera, che viene scartato silenziosamente (`wasDiscardedForToken()`); il pulsante resta per il controllo manuale. `give_token_b` è disattivato a meno che `firmware_status` non sia Idle / Alarm (`machineAllowsTokenRelease()`, la schermata si sottoscrive anche a `firmware_status`). Vedi `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5.
- **Display in sola lettura di grblHAL**: icona del titolo `read_only_s` quando il carattere visualizzato è `R` (impostata alla creazione e in `updateDisplayForStatus()`); etichetta di dettaglio seriale / BT (baud rate, indirizzo BT) colorata da `linkDetailColor()`: disattivata quando il trasporto è inattivo, avviso quando è connesso ma non `C`, normale quando è `C`.

```mermaid
stateDiagram-v2
    [*] --> WiFi_Down : transport_char_ ≠ 'C'
    [*] --> WiFi_Up : transport_char_ == 'C'

    WiFi_Down --> WiFi_Down : connect_telnet_b mostrato ma disabilitato
    WiFi_Up --> CNC_Disconnected : server_char_ == '?'
    WiFi_Up --> CNC_Connected : server_char_ == 'C' or 'R' or 'T'
    WiFi_Up --> CNC_AuthFailed : server_char_ == 'A'

    CNC_Disconnected --> CNC_Connected : premi → socketClient.connect()
    CNC_Connected --> CNC_Disconnected : premi → socketClient.disconnect()
    CNC_AuthFailed --> InputScreen : premi → inserisci le credenziali
```

**Modifiche di a14 (build client IP CNC):**

- **Nessun server salvato:** premendo il pulsante del server (o quando WiFi si connette durante il flusso di configurazione WiFi, `open_server_scan_when_connected`) si apre la [schermata di scansione dei server](network_scan_screens.md) invece di provare a connettersi a nulla.
- **Client in esecuzione vs arrestato:** `server_status` da solo non riesce a distinguere "nuovo tentativo" da "arrestato dall'utente" (entrambi riportano `?` finché il collegamento TCP non è attivo), quindi la schermata verifica anche se il task del client IP CNC è attivo. In esecuzione comprende le condizioni connesso, solo lettura e nuovo tentativo; un client arrestato dall'utente viene mostrato come non connesso, non come in connessione. Dopo una pressione lo stato del pulsante viene aggiornato dallo stato del client, poiché `server_status` potrebbe non cambiare.
- **Fallback sulla scansione dei server:** mentre la schermata mostra il client che prova a raggiungere il proprio server, viene armato un timer one-shot (`SERVER_AUTO_CONNECT_TIMEOUT_MS` = 20 s: un tentativo TCP può richiedere 10 s + 5 s di ritardo del nuovo tentativo); viene disarmato appena il server si connette o il client si arresta. Alla scadenza si apre la scansione dei server, così che l'utente possa confermare o scegliere un altro server (il client continua a riprovare in background).
- **Flusso di configurazione WiFi:** quando WiFi si connette dopo una modifica dell'SSID (che ha bloccato la riconnessione automatica della CNC), la schermata apre la scansione dei server se non è stato salvato alcun server, altrimenti si connette a quello salvato con lo stesso fallback.

### Pulsante 2 — Indietro (destra)

Presente sempre e sempre abilitato. Attiva la catena standard `cleanup_timer → transition_timer` che distrugge in sicurezza questa schermata e naviga verso `config.return_screen` (tipicamente `ESP3DScreenType::main`).

### Cosa mostra la schermata (a14)

La schermata riguarda solo il **collegamento CNC**:

- La riga WiFi è mostrata e gestita solo quando il WiFi trasporta il collegamento CNC (output socket / client WebSocket), indipendentemente dalla modalità radio (in caso di fallback `wifi_ap_config` l'utente ha comunque bisogno di vedere lo stato del WiFi per correggerlo). Con un output seriale / UART Ext il WiFi (telnet remoto / di debug) resta invisibile.
- L'etichetta di stato del server socket (telnet) è mostrata solo in WiFi STA con un output client WiFi CNC.
- UART Ext usa l'impostazione del baud rate seriale quando `UART_EXT_SAME_AS_SERIAL` è impostata.
- L'apertura della schermata di scansione BT è racchiusa in `try` / `catch`; la schermata si registra con `registerScreen(type, screen, prepareForDestruction)`.

---

## Flusso dei dati della sottoscrizione

```mermaid
sequenceDiagram
    participant Transport as Task di trasporto (Core 0)
    participant Values as ESP3DValues
    participant LVGL as Task LVGL (Core 1)
    participant Screen as connectionStatusScreen

    Transport->>Values: set_value(connection_status, "C")
    Values->>Values: Accoda l'aggiornamento
    LVGL->>Values: handle() - chiamata a ogni tick LVGL
    Values->>Screen: onConnectionStatusUpdate(connection_status, "C")
    Screen->>Screen: transport_char_ = 'C'
    Screen->>Screen: updateDisplayForStatus()
    Screen->>Screen: updateButtonsForStatus()
    Screen->>LVGL: lv_label_set_text(title_label_, "Connected")
    Screen->>LVGL: lv_obj_set_style_bg_color(title_section_, green)
    Screen->>LVGL: lv_obj_add_flag(spinner_, LV_OBJ_FLAG_HIDDEN)
    Screen->>LVGL: vb->update_button(0, &no_wifi_s, true)
```

> **Sicurezza del thread**: tutte le chiamate `lv_obj_*` avvengono nel task LVGL (Core 1) perché `ESP3DValues::handle()` viene chiamato dal timer di tick LVGL e le callback di sottoscrizione vengono invocate in modo sincrono da `handle()`. I task di trasporto sul Core 0 chiamano solo `set_value()`, che accoda l'aggiornamento in un buffer circolare thread-safe senza toccare gli oggetti LVGL.

---

## Ciclo di vita della schermata

```mermaid
flowchart TD
    A["connectionStatusScreen::create(config)"] --> B["Reimposta lo stato di transizione\nmacro ESP3D_TRANSITION_RESET"]
    B --> C["Legge i valori iniziali di transport_char_ e server_char_\nda ESP3DValues::get_value()"]
    C --> D["Configura 3 voci virtual_button_conf_t"]
    D --> E["new GenericScreen - nothrow"]
    E --> F["Crea l'albero dei widget LVGL\nbarra del titolo, riquadro del contenuto, etichette, spinner"]
    F --> G["updateButtonsForStatus()"]
    G --> H["subscribe(connection_status)\nsubscribe(server_status)\nsubscribe(socket_server_status) - facoltativo"]
    H --> I["UIManager::registerScreen()"]
    I --> J["Collega LV_EVENT_DELETE → onScreenDestroy"]
    J --> K["Schermata attiva - ricezione aggiornamenti in tempo reale"]

    K --> L{L'utente preme Indietro}
    L --> M["on_back_release()"]
    M --> N["cleanup_timer_cb\nESP3D_CLEANUP_TIMER_BODY"]
    N --> O["prepareForDestruction()\nunsubscribe all\nscreen_instance_->prepareForDestruction()\nnull all UI pointers"]
    O --> P["transition_timer_cb fires after\nESP3D_TRANSITION_SCREEN_DELAY_MS"]
    P --> Q["createScreen(return_screen)"]
    Q --> R["LV_EVENT_DELETE → onScreenDestroy\nUIManager::unregisterScreen()\ndelete screen_instance_"]
```

La protezione `prepareForDestruction()` (`is_prepared_for_destruction_` + `cleanup_executed_`) impedisce una doppia disiscrizione se sia una callback del timer sia `onScreenDestroy` vengono eseguite in rapida successione: un rischio reale nel modello di eventi di LVGL durante transizioni rapide. Questo pattern è descritto in dettaglio in [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

---

## Flussi di autenticazione

### Autenticazione WiFi non riuscita (`transport_char_ == 'A'`)

L'utente ha premuto Btn 0 mentre lo stato del trasporto è `'A'`. La schermata apre `inputScreen` in modalità alfanumerica (password) e torna a `wifi_scan` al completamento.

```mermaid
sequenceDiagram
    participant User
    participant Screen as connectionStatusScreen
    participant IS as inputScreen (password)
    participant Network as ESP3DNetwork

    User->>Screen: premi Btn 0 (icona unlock_b)
    Screen->>Screen: on_transport_release()
    Screen->>Screen: legge sta_password memorizzato in NVS
    Screen->>IS: inputScreen::create(data)\nkeyboard=Alphanumeric, return=wifi_scan
    User->>IS: inserisce la nuova password → OK
    IS->>Network: writeString(sta_password, new_pwd)
    IS->>Network: setModeAsync(wifi_sta)
    Network-->>Screen: connection_status → 'T' poi 'C' o 'A'
```

### Errore del PIN Bluetooth / passkey BLE (`transport_char_ == 'A'`)

La funzione helper `openBTPinInput()` seleziona la lunghezza corretta del PIN (4 cifre per BT Classic HC-06, 6 cifre per la passkey BLE) e l'indice dell'impostazione NVS in base al client di output attivo. Passare `allow_empty=true` consente un PIN vuoto, il che significa nessuna autenticazione (SEC_NONE).

```mermaid
sequenceDiagram
    participant User
    participant Screen as connectionStatusScreen
    participant IS as inputScreen (PIN)
    participant BT as BTSerialClient o BTBleClient

    User->>Screen: premi Btn 0 (icona unlock_b)
    Screen->>Screen: openBTPinInput()
    Screen->>IS: show_pin_input(return_screen, title, stored_pin, ...)\nallow_empty=true per la modalità senza autenticazione
    User->>IS: inserisce il PIN o la chiave di accesso → OK
    IS->>BT: writeString(pin_setting, new_pin)
    IS->>BT: clearBondedDevices()
    IS->>BT: connect()
    BT-->>Screen: connection_status → 'T' poi 'C' o 'A'
```

Consulta [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) per i dettagli sulle modalità di tastiera PIN e alfanumerica.

---

## Relazione con ConnectionStatusComponent

Il compatto `ConnectionStatusComponent` (definito separatamente per ogni variante di firmware CNC in `main/display/cnc/fluidnc/components/`, `main/display/cnc/grbl/components/` e `main/display/cnc/grblhal/components/`) è un **widget leggero integrabile** mostrato all'interno delle schermate operative (schermata di stato, schermata jog, schermata sonda).

| Aspetto | `ConnectionStatusComponent` | `connectionStatusScreen` |
|--------|---------------------------|--------------------------|
| Tipo | Widget inline (icona + spinner) | Modale a schermo intero |
| Scopo | Indicatore di stato passivo | Centro diagnostico e di azioni interattivo |
| Pulsanti | Nessuno — toccando si apre questa schermata | 3 pulsanti di azione adattivi |
| Navigazione | Tocco → apre la schermata `connection_status` | Pulsante Indietro → torna a `return_screen` |
| Stato monitorato | `transport_char_` + `server_char_` | `transport_char_` + `server_char_` |
| Logica di visualizzazione | `compute_display_state()` | `computeDisplayChar()` (logica identica) |
| Nuovo tentativo di autenticazione | Non disponibile | Flusso completo di reinserimento del PIN / password |

Quando l'utente tocca l'icona del `ConnectionStatusComponent`, un timer esegue `createScreen(ESP3DScreenType::connection_status)` con la schermata genitore impostata come `return_screen`, aprendo questa vista a schermo intero.

```mermaid
graph LR
    CSC["ConnectionStatusComponent\n(widget incorporato)"] -- "toccando → timer" --> SCREEN["connectionStatusScreen\n(questo modulo)"]
    SCREEN -- "Pulsante indietro" --> PARENT["schermata CNC genitore\nmain / status / jog"]
```

---

## Protezioni delle funzionalità in fase di compilazione

La schermata viene compilata in modo condizionale in base alle funzionalità di trasporto attive. Solo le funzionalità abilitate contribuiscono con codice:

| Simbolo del preprocessor | Effetto su questa schermata |
|---------------------|-----------------------|
| `ESP3D_WIFI_FEATURE` | Abilita il pulsante del trasporto WiFi, l'etichetta di rete (`WiFi: SSID`), `esp_wifi_sta_get_ap_info()` |
| `ESP3D_BT_SERIAL_FEATURE` | Abilita il flusso di connessione / disconnessione / PIN di BT Classic |
| `ESP3D_BT_BLE_FEATURE` | Abilita il flusso di connessione / disconnessione / passkey di BLE |
| `ESP3D_SOCKET_CLIENT_FEATURE` | Abilita il pulsante centrale per la connessione CNC tramite socket TCP |
| `ESP3D_WS_CLIENT_SERVICE_FEATURE` | Abilita il pulsante centrale per la connessione CNC tramite WebSocket |
| `ESP3D_UART_EXT_FEATURE` | Abilita la connessione / disconnessione del modulo UART esterno |
| `ESP3D_SOCKET_SERVER_FEATURE` | Aggiunge `socket_label_` che mostra lo stato del server socket locale (solo WiFi STA) |

> **Esclusione reciproca**: `ESP3D_SOCKET_CLIENT_FEATURE` e `ESP3D_BT_SERIAL_FEATURE` / `ESP3D_BT_BLE_FEATURE` sono mutuamente esclusivi a livello di compilazione, come verificato da `cmake/sanity_check.cmake`. La logica del pulsante centrale riflette questo: le build BT nascondono sempre Btn 1; le build WiFi + Socket lo mostrano solo quando il client di output attivo è un client IP. Vedi [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) per la matrice completa di compatibilità.

---

## Decisioni di progettazione e vincoli principali

### Nessun accesso agli oggetti LVGL dai task in background

Tutte le chiamate `lv_obj_*` (testo dell'etichetta, colore, visibilità, spinner) avvengono esclusivamente all'interno delle callback di sottoscrizione e delle callback di rilascio del pulsante, che vengono eseguite entrambe nel **task LVGL (Core 1)**. I task di trasporto sul Core 0 chiamano solo `ESP3DValues::set_value()`, che accoda l'aggiornamento in un buffer circolare thread-safe senza toccare gli oggetti LVGL. Questo è il pattern obbligatorio per tutti gli aggiornamenti dell'interfaccia in questo progetto: vedi la sezione sui vincoli LVGL di `CLAUDE.md`.

### `prepareForDestruction()` prima della navigazione

Qualsiasi percorso di codice che crea una nuova schermata (pressione di Back, inserimento del PIN, reindirizzamento dalla scansione WiFi) deve chiamare prima `prepareForDestruction()` oppure fornirla come callback `prepare_current_screen_destruction`. Questo disiscrive tutte le callback di valore prima che l'albero degli oggetti LVGL inizi a essere distrutto, impedendo alle callback di essere eseguite su un albero di widget parzialmente distrutto durante il ritardo di transizione.

### Allocazione `std::nothrow`

`GenericScreen` viene allocato con `new (std::nothrow)` per prevenire eccezioni non gestite nel contesto LVGL. Un'eccezione non gestita in una callback LVGL causerebbe il reset della scheda. Un'allocazione non riuscita viene registrata nei log con le diagnostiche dell'heap e la funzione termina anticipatamente, lasciando intatta la schermata esistente.

### Immagini icona I4 — nessun ricolor

L'icona `status_s` nella barra del titolo usa il formato immagine I4 (a indici su 4 bit) di LVGL 9.2. Applicare `image_recolor` con `LV_OPA_COVER` alle immagini a indici elimina silenziosamente l'alpha dei pixel, rendendo l'icona invisibile. La palette è pre-elaborata con pixel quasi bianchi che vengono renderizzati correttamente su tutti i colori di sfondo della barra del titolo, senza richiedere un ricolor in fase di esecuzione.

### Spinner sempre nella colonna flex

Lo spinner viene creato una sola volta durante la creazione della schermata e inserito nella colonna flex del contenuto. Viene mostrato o nascosto con `LV_OBJ_FLAG_HIDDEN` in base a `computeDisplayChar() == 'T'`. Questo evita il costo di creazione ed eliminazione di oggetti LVGL all'interno di una callback di sottoscrizione che viene eseguita a ogni cambio di stato.

### Etichette con codice colore (modalità WiFi + Socket)

Nelle build WiFi + socket/WebSocket, l'etichetta di rete e l'etichetta delle informazioni sul dispositivo usano una codifica a tre colori aggiornata a ogni callback di stato:

- **Grigio** (`ESP3D_DISABLED_COLOR`): il WiFi non è associato — l'host CNC non è raggiungibile.
- **Arancione** (`ESP3D_INDICATOR_WARNING_COLOR`): il WiFi è attivo ma il CNC non è connesso.
- **Testo normale** (`ESP3D_SCREEN_BACKGROUND_TEXT_COLOR`): entrambi i livelli sono connessi.

---

## Documentazione correlata

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — Panoramica del sistema di schermate, classe base `GenericScreen`, registro delle schermate di UIManager
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — Pattern di transizione basati su timer: `cleanup_timer`, `transition_timer`, guardia `prepareForDestruction()`
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Protocollo completo dello stato della connessione (`U`, `T`, `C`, `?`, `A`), sequenza di inizializzazione condivisa tra i vari trasporti
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — Modale di inserimento PIN / password `inputScreen` usata per i flussi di nuovo tentativo di autenticazione
- [ui_components.md](ui_components.md) — `VirtualButtonsComponent`, `GenericScreen` e altri componenti condivisi dell'interfaccia
- [values.md](values.md) — Store osservabile `ESP3DValues`, API di sottoscrizione, modello di thread-safety
- [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Regole di esclusione reciproca WiFi / BT / socket-client, budget delle risorse
