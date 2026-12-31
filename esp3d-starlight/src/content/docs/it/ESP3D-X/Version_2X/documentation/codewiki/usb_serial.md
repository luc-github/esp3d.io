---
title: "Modulo seriale USB"
---

# Modulo seriale USB

Il modulo `usb_serial` fornisce la comunicazione seriale di basso livello in modalità host USB OTG per il firmware della Pibot CNC Pendant. Inizializza la periferica USB OTG integrata dell'ESP32-S3 in modalità host, installa la libreria USB Host di ESP-IDF e il driver host CDC-ACM e registra un insieme di driver per chip Virtual COM Port (VCP) che coprono nel complesso gli adapter USB-seriale più comuni presenti sulle schede dei controller CNC. È implementato in `hardware/drivers_usb_otg/usb_serial/` ed è utilizzato dal [`ESP3DUsbSerialClient`](Communication_Transports.md) a livello di applicazione, che gestisce il buffering, la riconnessione e l'integrazione nella pipeline GCode.

---

## Scopo e ambito del modulo

| Aspetto | Proprietario |
|---|---|
| Inizializzazione del PHY USB (modalità host) | Questo modulo |
| Ciclo di vita della libreria USB Host | Questo modulo |
| Installazione del driver host CDC-ACM | Questo modulo |
| Registrazione dei driver VCP (6 chipset) | Questo modulo |
| Loop di eventi host USB (`usb_lib_task`) | Questo modulo |
| Apertura del dispositivo / baud rate / negoziazione delle linee di controllo | Questo modulo (driver VCP) |
| Polling della connessione, buffering RX, pipeline GCode | [`ESP3DUsbSerialClient`](Communication_Transports.md) |
| Assegnazione dei pin a livello di scheda e integrazione BSP | [`bsp_usb_serial`](bsp_usb_serial.md) |

---

## Panoramica dell'architettura

```mermaid
graph TB
    subgraph AppLayer["Livello applicativo"]
        USC["ESP3DUsbSerialClient\nmain/modules/usb_serial/"]
    end

    subgraph HWDriver["USB Serial Hardware Driver (this module)\nhardware/drivers_usb_otg/usb_serial/"]
        direction TB
        INIT["usb_serial_init()\nusb_serial_create_task()\nusb_serial_deinit()"]
        TASK["usb_lib_task()\nFreeRTOS - USB host event loop"]
        CDC["CDC-ACM Host Driver\ncdc_acm_host_install()"]
        VCPSVC["VCP Service\nesp_usb::VCP"]

        subgraph BUILTIN["Driver VCP integrati (ESP-IDF)"]
            FT["FT23x\n(FTDI)"]
            CP["CP210x\n(Silicon Labs)"]
            CH34["CH34x\n(WCH)"]
        end

        subgraph CUSTOM["Driver VCP personalizzati (progetto)"]
            PL["PL2303\n(Prolific)\npl2303/"]
            CH91["CH9102\n(WCH)\nch9102/"]
            STM["STM32 VCP\n(STMicroelectronics)\nstm32/"]
        end

        INIT --> TASK
        INIT --> CDC
        CDC --> VCPSVC
        VCPSVC --> BUILTIN
        VCPSVC --> CUSTOM
    end

    subgraph ESPIDF["Stack USB ESP-IDF"]
        PHY["USB OTG PHY\n(Internal, Host mode)"]
        HOSTLIB["libreria usb_host"]
    end

    INIT --> PHY
    INIT --> HOSTLIB
    HOSTLIB --> TASK
    AppLayer -->|"usb_serial_init/create_task\nVCP::open()"| HWDriver
```

---

## Struttura delle directory

```
hardware/drivers_usb_otg/usb_serial/
├── usb_serial.cpp          ← PHY init, host library install, task creation, VCP registration
├── usb_serial.h            ← Public C API declarations
├── usb_serial_def.h        ← Task stack / priority / core constants
├── ch9102/
│   ├── usb_host_ch9102_vcp.c   ← CH9102 VCP driver (baud algorithm, LCR, modem control)
│   ├── vcp_ch9102.hpp          ← C++ VCP wrapper (auto-detect + open)
│   └── vcp_ch9102.h            ← VID/PID constants
├── pl2303/
│   ├── usb_host_pl2303_vcp.c   ← PL2303 VCP driver
│   ├── vcp_pl2303.hpp
│   └── vcp_pl2303.h
└── stm32/
    ├── usb_host_stm32_vcp.c    ← STM32 native USB CDC driver
    ├── vcp_stm32.hpp
    └── vcp_stm32.h
```

> FT23x, CP210x e CH34x sono gestiti dai driver VCP integrati nel componente `usb_host` di ESP-IDF. Non è necessario alcun file `.c` personalizzato per questi chipset.

---

## Relazioni tra i componenti

```mermaid
graph LR
    subgraph BSP["Livello di astrazione hardware"]
        BSP_USB["bsp_usb_serial\n(BSP component group)"]
    end

    subgraph MOD["modulo usb_serial"]
        CORE["usb_serial.cpp\n(init / task / registration)"]
        CH9102["ch9102/\nusb_host_ch9102_vcp.c"]
        PL2303["pl2303/\nusb_host_pl2303_vcp.c"]
        STM32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph TRANS["Trasporti di comunicazione"]
        CLIENT["ESP3DUsbSerialClient\nmain/modules/usb_serial/"]
    end

    subgraph GCODE["Protocollo CNC e motore GCode"]
        HOST["ESP3DGCodeHostService"]
    end

    BSP_USB --> MOD
    CORE --> CH9102
    CORE --> PL2303
    CORE --> STM32
    CLIENT --> CORE
    CLIENT --> HOST
```

---

## Funzioni principali

### `usb_serial_init()`

Avvia lo stack host USB. Deve essere chiamata una volta prima di poter aprire qualsiasi dispositivo VCP.

```c
esp_err_t usb_serial_init();
```

Sequenza interna:
```
usb_new_phy()         ← USB_PHY_CTRL_OTG / USB_PHY_TARGET_INT / USB_OTG_MODE_HOST / speed auto
usb_host_install()    ← skip_phy_setup=true, ESP_INTR_FLAG_LEVEL1, no enum filter
```

L'handle del PHY è memorizzato nella variabile statica `phy_hdl` privata del modulo; `skip_phy_setup = true` impedisce alla libreria host di riconfigurare il PHY già inizializzato.

---

### `usb_serial_create_task()`

Crea il task FreeRTOS `usb_lib` e completa l'avvio dello stack.

```c
esp_err_t usb_serial_create_task();
```

Passaggi eseguiti:
1. `xTaskCreatePinnedToCore(usb_lib_task, "usb_lib", ...)` — vincolato a `ESP3D_USB_LIB_TASK_CORE`
2. `cdc_acm_host_install(NULL)`
3. Sei chiamate a `VCP::register_driver<T>()` (in ordine: FT23x, CP210x, CH34x, PL2303, CH9102, STM32VCP)

Restituisce `ESP_FAIL` se il task non può essere creato o se l'installazione di CDC-ACM fallisce.

---

### `usb_lib_task(void *arg)`

Task FreeRTOS permanente. Si blocca su `usb_host_lib_handle_events(portMAX_DELAY, &event_flags)` e reagisce agli eventi della libreria:

| Flag evento | Azione |
|---|---|
| `USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS` | Chiama `usb_host_device_free_all()` per liberare la memoria del dispositivo quando nessun client mantiene un handle aperto |
| `USB_HOST_LIB_EVENT_FLAGS_ALL_FREE` | Registra l'evento; continua il ciclo per supportare la riconnessione a caldo senza riavvio |

La chiamata a `usb_host_lib_handle_events()` è racchiusa in un blocco `try/catch(...)` per assorbire le eccezioni C++ spurie generate dallo stack USB dell'IDF in alcune condizioni di concorrenza con lo scollegamento a caldo. Catturare l'eccezione impedisce che il task vada in crash e preserva la capacità di riconnessione.

---

### `usb_serial_deinit()`

Smonta l'intero stack USB in ordine inverso:

```c
esp_err_t usb_serial_deinit();
```

```
usb_serial_delete_task()    → cdc_acm_host_uninstall() then vTaskDelete
usb_host_device_free_all()
usb_host_uninstall()        ← may return ESP_ERR_INVALID_STATE if device still connected (logged, not fatal)
usb_del_phy(phy_hdl)
phy_hdl = NULL
```

### `usb_serial_delete_task()`

Tenta prima `cdc_acm_host_uninstall()`. Se l'operazione fallisce (ad es. il dispositivo è ancora attivo), elimina forzatamente l'handle del task e restituisce `ESP_OK` per consentire al chiamante di portare a termine la chiusura.

---

## Sequenza di inizializzazione

```mermaid
sequenceDiagram
    participant App as ESP3DUsbSerialClient
    participant Mod as usb_serial.cpp
    participant PHY as USB OTG PHY
    participant Host as Libreria host USB
    participant CDC as Driver CDC-ACM
    participant VCP as Servizio VCP

    App->>Mod: usb_serial_init()
    Mod->>PHY: usb_new_phy() [modalità host]
    Mod->>Host: usb_host_install()
    Mod-->>App: ESP_OK

    App->>Mod: usb_serial_create_task()
    Mod->>Host: xTaskCreatePinnedToCore(usb_lib_task)
    Mod->>CDC: cdc_acm_host_install()
    Mod->>VCP: register_driver<FT23x, CP210x, CH34x>()
    Mod->>VCP: register_driver<PL2303, CH9102, STM32VCP>()
    Mod-->>App: ESP_OK

    loop Ciclo eventi host USB (usb_lib_task)
        Host-->>Mod: event_flags
        alt NESSUN CLIENT
            Mod->>Host: usb_host_device_free_all()
        else TUTTI LIBERI
            Mod->>Mod: registra e continua
        end
    end
```

---

## Interfaccia del driver VCP

Ogni driver VCP si aggancia al framework CDC-ACM sovrascrivendo tre puntatori a funzione sull'handle `cdc_acm_dev_hdl_t` dopo aver chiamato correttamente `cdc_acm_host_open()`:

```c
cdc_hdl->intf_func.line_coding_set        = <driver>_line_coding_set;
cdc_hdl->intf_func.set_control_line_state = <driver>_set_control_line_state;
cdc_hdl->intf_func.line_coding_get        = <driver>_line_coding_get; // STM32 only
```

Questo pattern di hook fa sì che le chiamate del livello superiore a `cdc_acm_host_line_coding_set()` e `cdc_acm_host_set_control_line_state()` vengano instradate in modo trasparente verso il protocollo specifico del chip corretto, senza che siano necessarie modifiche in `ESP3DUsbSerialClient`.

### Flusso di apertura VCP (pattern comune)

```mermaid
flowchart TD
    OPEN["xxx_vcp_open(pid, iface_idx, dev_config, &hdl)"]
    AUTO{"pid == PID_AUTO?"}
    LOOP["Itera supported_pids[]\nchiama cdc_acm_host_open() per ciascuno"]
    DIRECT["cdc_acm_host_open(VID, pid, ...)"]
    OK{"ESP_OK?"}
    HOOK["Scrivi le callback di intf_func:\nline_coding_set\nset_control_line_state\n[line_coding_get - solo STM32]"]
    RET_OK["Restituisci ESP_OK + handle"]
    RET_FAIL["Restituisci ESP_ERR_NOT_FOUND"]

    OPEN --> AUTO
    AUTO -->|sì| LOOP
    AUTO -->|no| DIRECT
    LOOP --> OK
    DIRECT --> OK
    OK -->|sì| HOOK --> RET_OK
    OK -->|no - tutti i PID esauriti| RET_FAIL
```

## Driver VCP personalizzati

### CH9102 (WCH CH9102F / CH9102X)

**File:** `ch9102/usb_host_ch9102_vcp.c`  
**VID:** `0x1A86` | **PID di auto-rilevamento:** `CH9102F_PID`, `CH9102X_PID`

Utilizza richieste specifiche del vendor (`CMD_WRITE = 0x9A`) verso un'interfaccia di registro, non richieste di classe CDC standard.

#### Codifica del baud rate

Un pre-divisore di clock `b` viene selezionato in base alla banda di baud rate, quindi un fattore a 8 bit `a` viene calcolato con arrotondamento all'intero più vicino:

| Intervallo di baud | Sorgente di clock | Pre-divisore `b` |
|---|---|---|
| > 23 529 bps | 6 000 000 Hz | 3 |
| > 2 941 bps | 750 000 Hz | 2 |
| > 367 bps | 93 750 Hz | 1 |
| ≤ 367 bps | 11 719 Hz | 0 |

Due casi speciali codificati direttamente: `921 600 bps → (0xF3, 7)`, `307 200 bps → (0xD9, 7)`.

Il risultato viene scritto nel registro `0x1312` come `(factor << 8) | divisor | 0x80` tramite una richiesta vendor `CH9102_CMD_WRITE`.

#### Registro di controllo linea (`0x2518`)

| Bit | Significato |
|---|---|
| `0x80` | Abilita RX |
| `0x40` | Abilita TX |
| `0x20` | Selezione parità mark/space |
| `0x10` | Parità pari |
| `0x08` | Abilitazione parità |
| `0x04` | 2 bit di stop (1 bit di stop se azzerato) |
| `0x03/02/01/00` | 8/7/6/5 bit di dati |

#### Controllo del modem

`CMD_MODEM_OUT (0xA4)` — DTR → bit 5 (`0x20`), RTS → bit 6 (`0x40`). Entrambi vengono scritti in un'unica richiesta vendor.

---

### PL2303 (famiglia Prolific PL2303)

**File:** `pl2303/usb_host_pl2303_vcp.c`  
**VID:** `0x067B` | **PID di auto-rilevamento:** `PL2303_PID`, `PL2303_PID_HXD`, `PL2303_PID_RSAQ2`, `PL2303_PID_DCU11`

Utilizza richieste di classe vendor (tipo di richiesta `0x40`) allineate al protocollo del driver Linux PL2303 HX.

#### Baud rate

Il baud rate a 32 bit è suddiviso in due campi di una richiesta vendor `SET_LINE_CTL (0x20)`:
- `wValue` = i 16 bit superiori del baud rate
- `wIndex` = i 16 bit inferiori del baud rate

#### Parola di controllo linea

I bit di dati, la parità e i bit di stop vengono combinati con OR in un valore a 16 bit e scritti tramite una seconda richiesta `SET_LINE_CTL`:

| Parametro | Codifica del valore |
|---|---|
| Bit di dati | 5→`0x00`, 6→`0x01`, 7→`0x02`, 8→`0x03` |
| Parità | Nessuna/Dispari/Parì/Mark/Space → `0x00/0x08/0x18/0x28/0x38` |
| Bit di stop | 1→`0x00`, 2→`0x04` |

#### Controllo del modem

DTR e RTS vengono impostati e azzerati con quattro richieste vendor di scrittura separate:

| Segnale | Impostazione | Azzeramento |
|---|---|---|
| DTR | `0x12` | `0x11` |
| RTS | `0x14` | `0x13` |

---

### STM32 VCP (STMicroelectronics)

**File:** `stm32/usb_host_stm32_vcp.c`  
**VID:** `0x0483` | **PID di auto-rilevamento:** F4 Discovery, F1 Bluepill, G0/H7/L4 Nucleo

Il firmware STM32 che abilita la periferica USB VCP si presenta come un dispositivo CDC standard. Tutto il controllo usa `USB_BM_REQUEST_TYPE_TYPE_CLASS | USB_BM_REQUEST_TYPE_RECIP_INTERFACE` — nessun comando vendor.

| Funzione | Richiesta CDC | Direzione |
|---|---|---|
| `stm32_line_coding_set` | `USB_CDC_REQ_SET_LINE_CODING` | Classe, interfaccia OUT |
| `stm32_line_coding_get` | `USB_CDC_REQ_GET_LINE_CODING` | Classe, interfaccia IN |
| `stm32_set_control_line_state` | `USB_CDC_REQ_SET_CONTROL_LINE_STATE` | Bitmap: DTR = bit 0, RTS = bit 1 |

> STM32VCP è **l'unico driver in questo modulo che implementa `line_coding_get`**, consentendo all'host di rileggere la configurazione corrente del dispositivo.

---

## Riepilogo dei chipset supportati

| Chipset | Fornitore | VID | Origine del driver | PID di auto-rilevamento |
|---|---|---|---|---|
| FT23x | FTDI | `0x0403` | Integrato in ESP-IDF | Sì |
| CP210x | Silicon Labs | `0x10C4` | Integrato in ESP-IDF | Sì |
| CH34x | WCH | `0x1A86` | Integrato in ESP-IDF | Sì |
| PL2303 | Prolific | `0x067B` | Personalizzato del progetto | PL2303, HXD, RSAQ2, DCU11 |
| CH9102F/X | WCH | `0x1A86` | Personalizzato del progetto | CH9102F, CH9102X |
| STM32 VCP | STMicroelectronics | `0x0483` | Personalizzato del progetto | Schede F1/F4/G0/H7/L4 |

---

## Flusso dei dati per la connessione dei dispositivi

```mermaid
sequenceDiagram
    participant ConnTask as esp3d_usb_serial_connection_task
    participant Client as ESP3DUsbSerialClient
    participant VCP as Servizio VCP
    participant Driver as Driver VCP corrispondente
    participant CDC as CDC-ACM Host

    ConnTask->>Client: connectDevice()
    Client->>VCP: VCP::open(pid, iface, config, rx_callback, handle_event)
    VCP->>Driver: xxx_vcp_open(pid, iface, dev_config, &hdl)
    Driver->>CDC: cdc_acm_host_open(VID, PID, ...)
    CDC-->>Driver: cdc_hdl
    Driver->>Driver: hook intf_func.line_coding_set\nhook intf_func.set_control_line_state
    Driver-->>VCP: ESP_OK + cdc_hdl
    VCP-->>Client: handle CdcAcmDevice (_vcp_ptr)

    Client->>Driver: line_coding_set() - baud rate / bit di dati / parità / bit di stop
    Client->>Driver: set_control_line_state() - DTR=true, RTS=true
    Client->>Client: sendInitCommand()

    loop Ricezione dati RX
        CDC-->>Client: rx_callback(data, data_len)
        Client->>Client: handle_rx() → inserimento nella coda RX → host GCode
    end

    alt Disconnessione a caldo
        CDC-->>Client: handle_event(CDC_ACM_HOST_DEVICE_DISCONNECTED)
        Client->>Client: setConnected(false)\n_disconnect_pending = true
        Note over Client: Smontaggio differito in handle() / end()\nper evitare conflitti con tx_blocking()
    end
```

---

## Riepilogo dei task FreeRTOS

| Nome del task | Funzione | Costante dello stack | Costante di priorità | Costante del core |
|---|---|---|---|---|
| `usb_lib` | `usb_lib_task` | `ESP3D_USB_LIB_TASK_SIZE` | `ESP3D_USB_LIB_TASK_PRIORITY` | `ESP3D_USB_LIB_TASK_CORE` |

Tutte e tre le costanti sono definite in `usb_serial_def.h`. Il task viene eseguito per l'intera durata del servizio seriale USB. Non deve essere affamato: se viene bloccato, ritarda l'enumerazione dei dispositivi, il rilevamento delle disconnessioni e la pulizia delle risorse.

Per una visione completa della topologia dei task concorrenti consulta [Trasporti di comunicazione](Communication_Transports.md).

---

## Grafo delle dipendenze

```mermaid
graph TD
    subgraph This["usb_serial (driver hardware)"]
        core["usb_serial.cpp"]
        ch9102["ch9102/\nusb_host_ch9102_vcp.c"]
        pl2303["pl2303/\nusb_host_pl2303_vcp.c"]
        stm32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph IDF["Componenti ESP-IDF"]
        usb_host["usb/usb_host.h\n(installazione/disinstallazione/eventi)"]
        cdc_acm["usb/cdc_acm_host.h\n(installazione/apertura/invio)"]
        usb_phy["esp_private/usb_phy.h\n(controllo PHY)"]
        cdc_common["esp_private/cdc_host_common.h\n(hook intf_func)"]
        usb_types["usb/usb_types_ch9.h\n(maschere dei tipi di richiesta)"]
        vcp_builtin["usb/vcp.hpp + vcp_ftdi / vcp_cp210x / vcp_ch34x"]
        freertos["freertos/task.h"]
    end

    subgraph App["Applicazione"]
        client["ESP3DUsbSerialClient\n(serial_transports)"]
    end

    subgraph Log["Registrazione"]
        esp3d_log["esp3d_log / esp3d_log_e\n(core_platform)"]
    end

    core --> usb_host
    core --> cdc_acm
    core --> usb_phy
    core --> vcp_builtin
    core --> freertos
    core --> esp3d_log
    core --> ch9102
    core --> pl2303
    core --> stm32

    ch9102 --> cdc_acm
    ch9102 --> cdc_common
    ch9102 --> usb_types

    pl2303 --> cdc_acm
    pl2303 --> cdc_common
    pl2303 --> usb_types

    stm32 --> cdc_acm
    stm32 --> cdc_common
    stm32 --> usb_types

    client --> core
```

### Dipendenze esterne principali

| Header | Componente ESP-IDF | Scopo |
|---|---|---|
| `usb/usb_host.h` | `usb_host` | Installazione della libreria host, dispatch degli eventi, rilascio del dispositivo |
| `usb/cdc_acm_host.h` | `usb_host` | Driver di classe CDC-ACM, API per richieste personalizzate |
| `esp_private/usb_phy.h` | `usb_host` | Ciclo di vita del PHY OTG interno |
| `esp_private/cdc_host_common.h` | `usb_host` | Interni di `cdc_acm_dev_hdl_t` per l'aggancio di `intf_func` |
| `usb/vcp.hpp` + header del chip | `usb_host` | Registro dei servizi VCP + driver FT23x / CP210x / CH34x |
| `freertos/task.h` | FreeRTOS | Creazione, assegnazione a un core ed eliminazione dei task |
| `esp3d_log` | componente `esp3d_log` | Logging strutturato — vedi [logging](esp3d_log.md) |

---

## a14 Modifiche (`main/modules/usb_serial/`)

- **Risposte proprie inviate subito.** I messaggi ricevuti passano da `processRxMsg()` e `process()` chiama prima `sendOwnAnswer()`: una risposta lunga a un comando ricevuto su questo link (`[ESP400]`, `[ESP0]`, `[ESP740]`…) viene scritta immediatamente invece di far traboccare la coda TX. La scrittura sul trasporto è racchiusa in `writeTxMsg()`, condivisa con lo svuotamento TX di `handle()`.
- **Ammissione con memoria scarsa e righe perse.** Ogni riga ricevuta passa prima da `rxAdmit()` (una riga rifiutata viene scartata deliberatamente); i fallimenti di allocazione chiamano `esp3d_rx_line_lost()`, mentre una riga non inviata alla CNC chiama `esp3d_tx_line_lost()` (il suo `ok` non arriverà mai, S21). Vedi [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- I messaggi più grandi del buffer di trasferimento (`ESP3D_USB_SERIAL_TX_BUFFER_SIZE`) vengono inviati a chunk; la scrittura avviene nel task che possiede il percorso TX (`handle()` o il percorso di risposta diretta).
- Host (questo client OTG) e device (il nuovo client USB CDC device) condividono un unico controller OTG e sono esclusivi a tempo di build; vedi [Communication_Transports.md](Communication_Transports.md).

---

## Note di progettazione

### Gestione delle eccezioni in `usb_lib_task`

La chiamata a `usb_host_lib_handle_events()` è volutamente avvolta in `try/catch(...)`. Un problema noto dello stack USB di ESP-IDF può generare eccezioni C++ spurie durante lo scollegamento a caldo del dispositivo. Assorberle mantiene il task in vita per la riconnessione senza richiedere il riavvio del firmware.

### Distruzione differita della disconnessione

Quando viene generato `CDC_ACM_HOST_DEVICE_DISCONNECTED`, l'evento arriva nel contesto del task host USB, non nel task applicativo che possiede il mutex TX. `handle_event()` quindi si limita a impostare `_connected = false` e `_disconnect_pending = true`. Il distruttore di `CdcAcmDevice` viene chiamato in seguito da `handle()` o `end()`, che detengono `_tx_mutex`, evitando una race con una chiamata `tx_blocking()` in corso.

### Proprietà del PHY

`usb_serial_init()` acquisisce la proprietà esclusiva del PHY OTG interno tramite `usb_new_phy()`. L'handle viene memorizzato nella statica `phy_hdl` privata del modulo e non viene rilasciato fino a `usb_serial_deinit()`. Passare `skip_phy_setup = true` a `usb_host_install()` garantisce che la libreria host non riconfiguri il PHY già inizializzato.

### Vincolo a istanza singola

`usb_host_install()` è un singleton globale in ESP-IDF. Chiamare `usb_serial_init()` una seconda volta senza prima chiamare `usb_serial_deinit()` restituisce `ESP_ERR_INVALID_STATE`. Il modulo non ha alcuna protezione contro questo caso; la chiamata è responsabile della corretta gestione del ciclo di vita.

---

## Abilitazione in fase di build

Il driver seriale USB viene compilato condizionalmente tramite il sistema di feature flag (vedi [`Build Toolchain`](Build_and_Development_Tools.md)). L'opzione che lo controlla è tipicamente `USB_SERIAL_SERVICE` nel `CMakeLists.txt` della scheda.

**Vincolo di piattaforma:** la modalità host OTG USB richiede il PHY OTG integrato nell'ESP32-S3. Non è disponibile sull'ESP32 originale. Abilitare questa funzionalità su una scheda non supportata provoca un fallimento dell'inizializzazione del PHY all'avvio.

**Esclusione reciproca con Bluetooth:** sulle varianti senza PSRAM lo stack host USB e lo stack Bluetooth non possono coesistere a causa della pressione sulla RAM. `cmake/sanity_check.cmake` impone questa esclusione a tempo di build (vedi [`Hardware Abstraction Layer`](bsp.md) per la matrice completa dei vincoli).

---

## Documentazione correlata

- [bsp_usb_serial.md](bsp_usb_serial.md) — vista del gruppo di componenti a livello BSP di questo modulo (driver fratelli, hook di inizializzazione della scheda)
- [serial_transports.md](Communication_Transports.md) — `ESP3DUsbSerialClient`: livello applicativo che utilizza questo driver; copre il task di connessione, il buffering RX/TX, la sequenza di comandi di inizializzazione e il ping keep-alive
- [bsp.md](bsp.md) — Panoramica completa dell'Hardware Abstraction Layer e dei gruppi di driver fratelli
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — Sequenza di inizializzazione della scheda e selezione del trasporto
- [logging.md](esp3d_log.md) — Convenzioni delle macro `esp3d_log` / `esp3d_log_e` utilizzate in tutto questo modulo


## Documenti di design (repository)

- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
