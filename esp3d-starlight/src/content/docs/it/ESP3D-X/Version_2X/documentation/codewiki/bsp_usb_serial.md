---
title: "Modulo BSP USB seriale"
---

# Modulo BSP USB seriale

Il modulo `bsp_usb_serial` fornisce il driver di host USB OTG di basso livello per la comunicazione USB-seriale nel firmware del pulsantiera CNC Pibot. Esecuzione sul periferico USB OTG integrato dell'ESP32-S3, inizializza lo stack host USB, gestisce un'attività FreeRTOS dedicata per gli eventi e registra un insieme di driver Virtual COM Port (VCP) che coprono i chipset di adattatori USB-seriale più comuni presenti sui controller CNC e sui loro accessori.

Questo modulo si trova alla base dello stack di trasporto seriale USB. Il livello superiore — `ESP3DUsbSerialClient` (vedi [serial_transports.md](Communication_Transports.md)) — si basa su questo driver per implementare l'intero ciclo di vita della connessione, il buffering RX/TX, la negoziazione del baud rate e l'integrazione con l'host GCode.

---

## Panoramica dell'architettura

```mermaid
graph TB
    subgraph HAL["Livello di astrazione hardware (bsp_usb_serial)"]
        direction TB
        PHY["PHY USB OTG\n(Interno, modalità host)"]
        HOST["Libreria USB host ESP-IDF\nusb_host_install / usb_host_uninstall"]
        TASK["usb_lib_task\n(FreeRTOS - usb_lib)"]
        CDC["Driver host CDC-ACM\ncdc_acm_host_install"]
        VCP_SVC["Servizio VCP\nesp_usb::VCP"]

        subgraph BUILTIN["Driver VCP integrati (ESP-IDF)"]
            FT["FT23x (FTDI)"]
            CP["CP210x (Silicon Labs)"]
            CH34["CH34x (WCH)"]
        end

        subgraph CUSTOM["Driver VCP personalizzati (progetto)"]
            PL["PL2303 (Prolific)"]
            CH91["CH9102 (WCH)"]
            STM["STM32 VCP\n(STMicroelectronics)"]
        end

        PHY --> HOST
        HOST --> TASK
        HOST --> CDC
        CDC --> VCP_SVC
        VCP_SVC --> BUILTIN
        VCP_SVC --> CUSTOM
    end

    subgraph APP["Livello applicativo"]
        USB_CLIENT["ESP3DUsbSerialClient\n(serial_transports)"]
    end

    CUSTOM --> USB_CLIENT
    BUILTIN --> USB_CLIENT
    USB_CLIENT -->|"connectDevice() / VCP::open()"| VCP_SVC
```

## Componenti del modulo

### Mappa dei file

| File | Ruolo |
|------|------|
| `hardware/drivers_usb_otg/usb_serial/usb_serial.cpp` | Init/deinit host, task della libreria USB, registrazione del driver VCP |
| `hardware/drivers_usb_otg/usb_serial/ch9102/usb_host_ch9102_vcp.c` | Driver VCP personalizzato — WCH CH9102(F/X) |
| `hardware/drivers_usb_otg/usb_serial/pl2303/usb_host_pl2303_vcp.c` | Driver VCP personalizzato — Prolific PL2303 |
| `hardware/drivers_usb_otg/usb_serial/stm32/usb_host_stm32_vcp.c` | Driver VCP personalizzato — VCP USB nativo STM32 |

---

## Funzioni principali

### `usb_serial.cpp` — Ciclo di vita dell'host

#### `usb_serial_init()`

Inizializza il PHY USB OTG interno in modalità host e poi installa la libreria host USB di ESP-IDF.

```
usb_new_phy()          — USB_PHY_CTRL_OTG, USB_PHY_TARGET_INT, USB_OTG_MODE_HOST
usb_host_install()     — skip_phy_setup=true, ESP_INTR_FLAG_LEVEL1
```

Deve essere chiamato prima di `usb_serial_create_task()`. Restituisce `ESP_FAIL` se non è possibile installare l'host.

#### `usb_serial_create_task()`

Crea il task FreeRTOS `usb_lib` ed esegue l'avvio completo dello stack CDC+VCP:

1. Associa `usb_lib_task` al core configurato con `ESP3D_USB_LIB_TASK_PRIORITY` / `ESP3D_USB_LIB_TASK_SIZE`.
2. Chiama `cdc_acm_host_install(NULL)`.
3. Registra tutti e sei i driver VCP (vedi [Registrazione dei driver VCP](#registrazione-dei-driver-vcp) sotto).

Restituisce `ESP_FAIL` se il task non può essere creato o se l'installazione di CDC-ACM fallisce.

#### `usb_lib_task(void *arg)`

Task FreeRTOS permanente (esegue su `ESP3D_USB_LIB_TASK_CORE`). Chiama `usb_host_lib_handle_events()` in un ciclo bloccante — avvolto in un `try/catch` per assorbire le eccezioni spurie che possono verificarsi alla disconnessione del dispositivo. Reagisce a due flag di evento:

| Flag | Azione |
|------|--------|
| `USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS` | Chiama `usb_host_device_free_all()` |
| `USB_HOST_LIB_EVENT_FLAGS_ALL_FREE` | Registra il log, continua (supporta la riconnessione) |

#### `usb_serial_deinit()`

Smonta lo stack in ordine inverso:

```
usb_serial_delete_task()   →  cdc_acm_host_uninstall / vTaskDelete
usb_host_device_free_all()
usb_host_uninstall()
usb_del_phy()
```

> **Nota:** `usb_host_uninstall()` restituisce `ESP_ERR_INVALID_STATE` se un dispositivo è ancora connesso; l'errore viene registrato ma la deinit continua.

#### `usb_serial_delete_task()`

Prova prima `cdc_acm_host_uninstall()`. Se fallisce, elimina forzatamente l'handle del task e restituisce `ESP_OK` per consentire comunque al chiamante di procedere con la disattivazione.

---

### Registrazione dei driver VCP

Tutti e sei i driver vengono registrati durante `usb_serial_create_task()` tramite il template `esp_usb::VCP::register_driver<T>()`:

```mermaid
graph LR
    REG["VCP Service\nesp_usb::VCP"]
    REG --> FT["FT23x - FTDI\n(integrato in ESP-IDF)"]
    REG --> CP["CP210x - Silicon Labs\n(integrato in ESP-IDF)"]
    REG --> CH34["CH34x - WCH\n(integrato in ESP-IDF)"]
    REG --> PL["PL2303 - Prolific\n(personalizzato del progetto)"]
    REG --> CH91["CH9102 - WCH\n(personalizzato del progetto)"]
    REG --> STM["STM32VCP - STMicroelectronics\n(personalizzato del progetto)"]
```

Quando `VCP::open()` viene chiamato dal livello superiore, il servizio verifica i driver registrati in ordine e seleziona il primo il cui VID/PID corrisponde al dispositivo connesso. I driver personalizzati collegano direttamente le loro callback `line_coding_set` / `set_control_line_state` (e facoltativamente `line_coding_get`) nella tabella delle funzioni di interfaccia `cdc_acm_dev_hdl_t` al momento dell'apertura.

---

## Dettagli dei driver VCP personalizzati

### CH9102 (`usb_host_ch9102_vcp.c`)

Rivolto ai chipset WCH CH9102F e CH9102X (VID `0x1A86`). Questi chip utilizzano un'interfaccia di registri specifica del produttore (`CMD_WRITE = 0x9A`) invece delle richieste standard della classe CDC.

#### PID supportati (ordine di rilevamento automatico)

| PID | Variante |
|-----|---------|
| `CH9102F_PID` | CH9102F |
| `CH9102X_PID` | CH9102X |

#### Algoritmo del baud rate

Un valore di registro a 16 bit viene calcolato tramite una formula personalizzata del divisore di clock. La sorgente di clock viene selezionata in bande:

| Intervallo di baud | Sorgente di clock | Byte divisore `b` |
|---|---|---|
| > 23 529 bps | 6 000 000 | 3 |
| > 2 941 bps | 750 000 | 2 |
| > 367 bps | 93 750 | 1 |
| ≤ 367 bps | 11 719 | 0 |

Casi speciali: 921 600 bps → `(0xF3, 7)` e 307 200 bps → `(0xD9, 7)`.

Il valore risultante viene scritto nel registro `0x1312` con il bit 7 impostato: `wValue = (factor << 8) | divisor | 0x80`.

#### Registro di controllo linea (LCR — `0x2518`)

| Campo di bit | Significato |
|---|---|
| `0x80` | Abilita RX |
| `0x40` | Abilita TX |
| `0x20` | Selezione parità mark/space |
| `0x10` | Parità pari |
| `0x08` | Abilita parità |
| `0x04` | 2 bit di stop |
| `0x03/02/01/00` | 8/7/6/5 bit di dati |

#### Controllo modem (`CMD_MODEM_OUT = 0xA4`)

DTR → bit 5 (`0x20`), RTS → bit 6 (`0x40`). Entrambi i segnali vengono scritti in un'unica richiesta al produttore.

---

### PL2303 (`usb_host_pl2303_vcp.c`)

Rivolto ai Prolific PL2303 e varianti (VID `0x067B`).

#### PID supportati (ordine di rilevamento automatico)

| Costante PID | Variante |
|---|---|
| `PL2303_PID` | Standard |
| `PL2303_PID_HXD` | Variante HXD |
| `PL2303_PID_RSAQ2` | RSAQ2 |
| `PL2303_PID_DCU11` | DCU11 |

#### Baud rate

Il baud rate è suddiviso nei campi `wValue` (16 bit alti) e `wIndex` (16 bit bassi) di una richiesta `SET_LINE_CTL (0x20)` al produttore, in conformità con il protocollo del driver Linux PL2303 HX.

#### Controllo linea

Tutti i parametri di linea (bit di dati, parità, bit di stop) vengono codificati in un valore a 16 bit e scritti tramite una seconda richiesta `SET_LINE_CTL`:

| Parametro | Codifica |
|---|---|
| Bit di dati | 5→`0x00`, 6→`0x01`, 7→`0x02`, 8→`0x03` |
| Parità | Nessuna/Dispari/Pari/Mark/Space → `0x00/0x08/0x18/0x28/0x38` |
| Bit di stop | 1→`0x00`, 2→`0x04` |

#### Controllo modem

DTR e RTS vengono impostati/azzerati con richieste separate al produttore:

| Segnale | Richiesta di impostazione | Richiesta di azzeramento |
|---|---|---|
| DTR | `0x12` | `0x11` |
| RTS | `0x14` | `0x13` |

---

### STM32 VCP (`usb_host_stm32_vcp.c`)

Rivolto ai microcontrollori STM32 configurati come VCP USB (VID `0x0483`). A differenza dei chip WCH e Prolific, il firmware STM32 implementa le richieste standard della classe CDC: non sono necessari comandi specifici del produttore.

#### PID supportati (ordine di rilevamento automatico)

| Costante PID | Scheda |
|---|---|
| `STM32F4_DISCOVERY_PID` | STM32F4 Discovery |
| `STM32F1_BLUEPILL_PID` | STM32F1 Blue Pill |
| `STM32G0_NUCLEO_PID` | STM32G0 Nucleo |
| `STM32H7_NUCLEO_PID` | STM32H7 Nucleo |
| `STM32L4_NUCLEO_PID` | STM32L4 Nucleo |

#### Richieste della classe CDC utilizzate

| Funzione | Richiesta CDC | Direzione |
|---|---|---|
| `stm32_line_coding_set` | `SET_LINE_CODING` | classe, interfaccia OUT |
| `stm32_line_coding_get` | `GET_LINE_CODING` | classe, interfaccia IN |
| `stm32_set_control_line_state` | `SET_CONTROL_LINE_STATE` | bitmap: DTR=bit0, RTS=bit1 |

STM32VCP è l'unico driver in questo modulo che fornisce anche `line_coding_get`.

---

## Riepilogo dei dispositivi supportati

| Chipset | Produttore | VID | Origine del driver | Note |
|---|---|---|---|---|
| FT23x | FTDI | `0x0403` | Integrato in ESP-IDF | Bridge USB-UART comune |
| CP210x | Silicon Labs | `0x10C4` | Integrato in ESP-IDF | Molto comune sulle schede di sviluppo |
| CH34x | WCH | `0x1A86` | Integrato in ESP-IDF | Serie CH340/CH341 |
| PL2303 | Prolific | `0x067B` | Personalizzato del progetto | PL2303, HXD, RSAQ2, DCU11 |
| CH9102F/X | WCH | `0x1A86` | Personalizzato del progetto | Bridge WCH più recente |
| STM32 VCP | STMicroelectronics | `0x0483` | Personalizzato del progetto | Schede F1/F4/G0/H7/L4 |

---

## Sequenza di inizializzazione e disattivazione

```mermaid
sequenceDiagram
    participant App as ESP3DUsbSerialClient<br/>(Livello applicativo)
    participant Init as usb_serial.cpp
    participant PHY as USB OTG PHY
    participant Host as Libreria host USB
    participant Task as usb_lib_task
    participant CDC as Driver CDC-ACM
    participant VCP as Servizio VCP

    App->>Init: usb_serial_init()
    Init->>PHY: usb_new_phy() - modalità host
    Init->>Host: usb_host_install()
    Init-->>App: ESP_OK

    App->>Init: usb_serial_create_task()
    Init->>Task: xTaskCreatePinnedToCore(usb_lib_task)
    Init->>CDC: cdc_acm_host_install()
    Init->>VCP: registra FT23x, CP210x, CH34x
    Init->>VCP: registra PL2303, CH9102, STM32VCP
    Init-->>App: ESP_OK

    loop Ciclo eventi USB
        Task->>Host: usb_host_lib_handle_events()
        Host-->>Task: event_flags
        alt NO_CLIENTS
            Task->>Host: usb_host_device_free_all()
        else ALL_FREE
            Task->>Task: registra e continua (supporto per la riconnessione)
        end
    end

    App->>Init: usb_serial_deinit()
    Init->>CDC: cdc_acm_host_uninstall()
    Init->>Task: vTaskDelete(usb_serial_xHandle)
    Init->>Host: usb_host_device_free_all()
    Init->>Host: usb_host_uninstall()
    Init->>PHY: usb_del_phy()
```

---

## Flusso di connessione dei dispositivi

```mermaid
sequenceDiagram
    participant Conn as Task di connessione<br/>(esp3d_usb_serial_connection_task)
    participant Client as ESP3DUsbSerialClient
    participant VCP as Servizio VCP
    participant Driver as Driver VCP corrispondente<br/>(CH9102 / PL2303 / STM32 / …)
    participant CDC as Host CDC-ACM

    Conn->>Client: connectDevice()
    Client->>VCP: VCP::open(pid, interface, config)
    VCP->>Driver: xxx_vcp_open(pid, interface, config)
    Driver->>CDC: cdc_acm_host_open(VID, PID, ...)
    CDC-->>Driver: cdc_hdl
    Driver->>Driver: hook delle callback intf_func\n(line_coding_set, set_control_line_state)
    Driver-->>VCP: ESP_OK + cdc_hdl
    VCP-->>Client: Handle CdcAcmDevice

    Client->>Driver: line_coding_set() - baud / formato
    Client->>Driver: set_control_line_state() - DTR / RTS

    loop Dati RX
        CDC-->>Client: rx_callback(data, len)
        Client->>Client: handle_rx() → aggiunta alla coda RX
    end

    alt Evento di disconnessione del dispositivo
        CDC-->>Client: handle_event(DEVICE_DISCONNECTED)
        Client->>Client: setConnected(false)\n_disconnect_pending = true
    end
```

---

## Dipendenze

```mermaid
graph TD
    subgraph This["bsp_usb_serial"]
        usb_serial["usb_serial.cpp"]
        ch9102["ch9102/\nusb_host_ch9102_vcp.c"]
        pl2303["pl2303/\nusb_host_pl2303_vcp.c"]
        stm32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph IDF["Componenti ESP-IDF"]
        usb_host_lib["usb/usb_host.h"]
        cdc_acm["usb/cdc_acm_host.h"]
        usb_phy["esp_private/usb_phy.h"]
        cdc_common["esp_private/cdc_host_common.h"]
        usb_types["usb/usb_types_ch9.h"]
        vcp_idf["usb/vcp.hpp\nvcp_ch34x / vcp_cp210x / vcp_ftdi"]
    end

    subgraph App["Livello applicativo"]
        usb_client["ESP3DUsbSerialClient\nserial_transports"]
    end

    subgraph Log["Registrazione dei log"]
        esp3d_log["esp3d_log\nPiattaforma principale"]
    end

    usb_serial --> usb_host_lib
    usb_serial --> cdc_acm
    usb_serial --> usb_phy
    usb_serial --> vcp_idf
    usb_serial --> ch9102
    usb_serial --> pl2303
    usb_serial --> stm32
    ch9102 --> cdc_acm
    ch9102 --> cdc_common
    ch9102 --> usb_types
    pl2303 --> cdc_acm
    pl2303 --> cdc_common
    pl2303 --> usb_types
    stm32 --> cdc_acm
    stm32 --> cdc_common
    stm32 --> usb_types
    usb_serial --> Log
    App --> usb_serial
```

### Dipendenze esterne

| Dipendenza | Origine | Scopo |
|---|---|---|
| `usb/usb_host.h` | ESP-IDF | Libreria host USB (installazione, event loop, gestione dei dispositivi) |
| `usb/cdc_acm_host.h` | ESP-IDF | Driver host della classe CDC-ACM |
| `esp_private/usb_phy.h` | ESP-IDF | Controllo del PHY USB OTG interno |
| `esp_private/cdc_host_common.h` | ESP-IDF | Interni di `cdc_acm_dev_hdl_t` per l'aggancio di `intf_func` |
| `usb/vcp.hpp` + header dei chip | ESP-IDF | Astrazione VCP + FT23x, CP210x, CH34x integrati |
| `freertos/task.h` | ESP-IDF | Creazione, pin ed eliminazione dei task |
| `esp3d_log` | Core Platform | Logging strutturato (vedi [logging.md](esp3d_log.md)) |

---

## Riepilogo del task FreeRTOS

| Nome task | Funzione | Stack | Priorità | Core |
|---|---|---|---|---|
| `usb_lib` | `usb_lib_task` | `ESP3D_USB_LIB_TASK_SIZE` | `ESP3D_USB_LIB_TASK_PRIORITY` | `ESP3D_USB_LIB_TASK_CORE` |

Le costanti del task sono definite in `usb_serial_def.h`. Il task viene eseguito per l'intera durata del servizio seriale USB e non deve essere affamato, poiché gestisce tutti gli eventi host USB, inclusa l'enumerazione e la disconnessione dei dispositivi.

---

## Note sul design

### Gestione delle eccezioni in `usb_lib_task`

La chiamata a `usb_host_lib_handle_events()` è racchiusa in `try/catch(...)`. Questo è intenzionale: un problema noto di ESP-IDF può generare eccezioni C++ spurie sugli eventi di hot-unplug dei dispositivi. Catturarle impedisce che il task vada in crash e preserva la capacità di riconnessione.

### Disconnessione differita

`ESP3DUsbSerialClient::handle_event()` non distrugge direttamente il `CdcAcmDevice` quando viene generato `CDC_ACM_HOST_DEVICE_DISCONNECTED` (questo evento arriva dal contesto del task host USB). Imposta invece `_connected = false` e `_disconnect_pending = true`. La distruzione effettiva del dispositivo è rinviata a `handle()` o `end()`, che possiedono il mutex TX e possono rilasciare l'oggetto in sicurezza senza competere con il percorso bloccante `tx_blocking()`.

### Proprietà del PHY

`usb_serial_init()` acquisisce la proprietà esclusiva del PHY USB OTG interno tramite `usb_new_phy()` e passa `skip_phy_setup = true` a `usb_host_install()` per impedire alla libreria host di riconfigurare il PHY. L'handle viene salvato nella statica `phy_hdl` privata del modulo e rilasciato solo in `usb_serial_deinit()`.

### Pattern di aggancio dei driver personalizzati

Tutti e tre i driver personalizzati del progetto condividono lo stesso pattern di integrazione:

1. Aprire il dispositivo CDC-ACM tramite `cdc_acm_host_open()` usando il VID e il PID specifici del chip.
2. Ottenere il `cdc_acm_dev_hdl_t` grezzo.
3. Sovrascrivere `intf_func.line_coding_set` e `intf_func.set_control_line_state` (e `line_coding_get` per STM32) con implementazioni specifiche del chip.

Ciò significa che le chiamate pubbliche `cdc_acm_host_line_coding_set()` e `cdc_acm_host_set_control_line_state()` del layer host CDC-ACM vengono inoltrate in modo trasparente al protocollo corretto del chip, senza alcuna modifica nel layer superiore.

---

## Documentazione correlata

- [serial_transports.md](Communication_Transports.md) — `ESP3DUsbSerialClient`: il client seriale USB di livello applicativo che utilizza questo driver
- [bsp.md](bsp.md) — Panoramica completa del modulo BSP e dei moduli driver di pari livello
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — Sequenza di inizializzazione della scheda che determina quale trasporto è attivo
- [logging.md](esp3d_log.md) — Riferimento delle macro `esp3d_log` / `esp3d_log_e`
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Ciclo di vita della connessione tra i trasporti e codici di stato
