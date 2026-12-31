---
title: "Modulo USB CDC Device"
---

# Modulo USB CDC Device

## Scopo e ambito del modulo

Il modulo **USB CDC device** consente a un PC di comunicare con la scheda tramite la sua porta USB nativa (solo ESP32-S2 / S3). La scheda è il **device** USB: il PC vede due porte seriali CDC-ACM. È l'opposto del modulo [USB Serial](usb_serial.md), in cui la scheda è l'**host** USB del chip USB-seriale di un controller CNC.

Due livelli:

| Livello | Percorso | Ruolo |
|---|---|---|
| Driver | `hardware/drivers_usb_device/usb_cdc_device/` | Proprietario esclusivo di TinyUSB (`espressif/esp_tinyusb ^1`): installazione, descriptor, entrambe le interfacce CDC, callback RX, lettura / scrittura di basso livello |
| Client | `main/modules/usb_cdc_device/` | `ESP3DUsbCdcDeviceClient` (`usbCdcDeviceClient`): un `ESP3DClient` sulla CDC #0 con il proprio task |

| Porta CDC | Costante | Usata da |
|---|---|---|
| CDC #0 | `USB_CDC_DEVICE_PORT_COMMAND` | `ESP3DUsbCdcDeviceClient` (questa pagina) |
| CDC #1 | `USB_CDC_DEVICE_PORT_LOG` | backend log 5 (`main/modules/log/usb_cdc/`, vedi [logging_backends](logging_backends.md)) |

Il client ha due ruoli, scelti in base al client di output CNC selezionato:

| Ruolo | Quando | Comportamento |
|---|---|---|
| **Canale comandi** (predefinito) | Il client di output non è `usb_cdc_device` | Un terminale del PC invia comandi ESP3D e G-code, riceve le risposte dirette e una copia di monitoraggio dei broadcast `all_clients` mentre mantiene la porta aperta (DTR). Stesso modello del client telnet `socket_server` |
| **Collegamento CNC** | `[ESP950]USB-CDC` (client di output `usb_cdc_device`) | Il lato host USB è quello della macchina. Stesso contratto del client `usb_serial`: comando di inizializzazione una volta per connessione, ciclo ping / inattività, stato della connessione, ogni riga G-code accodata (nessuno scarto da parte dell'osservatore). L'host deve attivare DTR |

Flag di funzionalità: `ESP3D_USB_CDC_DEVICE_FEATURE` (dall'opzione principale `USB_CDC_DEVICE_SERVICE`). Schede che la usano oggi: [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) e [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md).

---

## Panoramica dell'architettura

```mermaid
graph TD
    PC["PC: terminale o software host\ndue porte CDC-ACM"]

    subgraph DRV["hardware/drivers_usb_device/usb_cdc_device"]
        TUSB["TinyUSB task\nesp_tinyusb"]
        RXCB["usb_cdc_device_rx_cb\nsolo copia"]
        RING["buffer di stream statico\n1 KB, solo CDC #0"]
        API["usb_cdc_device_read / write\nusb_cdc_device_connected"]
    end

    subgraph CLI["main/modules/usb_cdc_device"]
        TASK["esp3d_usb_cdc_task\nreadData + handle"]
        CLIENT["ESP3DUsbCdcDeviceClient\ncodice RX / TX"]
    end

    LOG["backend log 5\nCDC #1"]
    CMD["esp3dCommands"]
    STREAM["ESP3DXStream\nhost gcode"]

    PC <--> TUSB
    TUSB --> RXCB --> RING
    RING --> API
    API --> TASK
    TASK --> CLIENT
    CLIENT -->|"canale comandi: destinazione stream"| CMD
    CLIENT -->|"collegamento CNC: destinazione all_clients"| STREAM
    CMD -->|"risposte + copie di monitoraggio"| CLIENT
    STREAM -->|"G-code, ruolo collegamento CNC"| CLIENT
    CLIENT -->|"writeTxMsg"| API
    LOG --> API
```

---

## Struttura delle directory

```
hardware/drivers_usb_device/usb_cdc_device/
├── CMakeLists.txt          # REQUIRES esp3d_log, PRIV_REQUIRES esp_tinyusb
├── idf_component.yml       # espressif/esp_tinyusb: "^1", idf >= 5.0
├── usb_cdc_device.c
└── usb_cdc_device.h

main/modules/usb_cdc_device/
├── esp3d_usb_cdc_device_client.cpp
└── esp3d_usb_cdc_device_client.h
```

`hardware/drivers_usb_device` viene aggiunto a `EXTRA_COMPONENT_DIRS` dal `board_config.cmake` della scheda solo quando `USB_CDC_DEVICE_SERVICE=ON`; `main/CMakeLists.txt` aggiunge `modules/usb_cdc_device` con la stessa opzione.

---

## Livello driver (`usb_cdc_device.c`)

Protezioni in fase di compilazione: `#error` in assenza di un controller USB OTG (`SOC_USB_OTG_SUPPORTED`) o con `CONFIG_TINYUSB_CDC_COUNT < 2`.

| Funzione | Comportamento |
|---|---|
| `usb_cdc_device_init()` | Idempotente. Crea il buffer statico dello stream RX (`USB_CDC_DEVICE_RX_BUFFER_SIZE` 1024 byte), installa TinyUSB con descriptor NULL (valori predefiniti di Kconfig: VID Espressif, schema PID TinyUSB, stringhe dallo sdkconfig della scheda), alimentato dal bus, senza monitoraggio VBUS, quindi inizializza CDC #0 e CDC #1 con la stessa callback RX. Non viene mai disinstallato a runtime |
| `usb_cdc_device_connected(port)` | `tud_ready()` (enumerato, non sospeso) **e** `tud_cdc_n_connected(port)` (DTR attivo) |
| `usb_cdc_device_read(port, buf, len, timeout_ms)` | Solo CDC #0: legge il buffer dello stream e attende al massimo `timeout_ms` il primo byte. Qualsiasi altra porta restituisce 0 |
| `usb_cdc_device_write(port, data, len, timeout_ms)` | Restituisce subito 0 se la porta non è connessa. Mette in coda con `tinyusb_cdcacm_write_queue()` e invia con `tinyusb_cdcacm_write_flush(itf, 0)` non bloccante; quando la FIFO TX è piena, attende un tick e riprova fino a `timeout_ms` o alla disconnessione. Restituisce i byte messi in coda (scrittura parziale possibile) |
| `usb_cdc_device_rx_overruns()` | Byte persi su CDC #0 perché il buffer dello stream era pieno |

Callback RX (contesto del task TinyUSB): legge chunk di 64 byte finché l'interfaccia è vuota; i byte di CDC #0 vanno nel buffer dello stream senza blocco (l'eccesso viene contato come overruns); l'input di CDC #1 viene consumato e scartato, così l'host non si blocca mai. Nessuna allocazione, nessun blocco, nessun log nella callback.

**Proprietà del PHY USB.** Una volta installato, TinyUSB possiede il PHY USB: USB-Serial-JTAG e il reset automatico di esptool non sono più disponibili, per flashare servono BOOT + RESET. Perciò `sdkconfig.usb_cdc_device` della scheda imposta `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y` (la console primaria resta su UART0; la console non viene mai instradata verso una porta TinyUSB).

---

## Livello client (`ESP3DUsbCdcDeviceClient`)

### Lifecycle

| Chiamante | Quando | Chiamata |
|---|---|---|
| `ESP3DX::begin()` (`main/core/esp3d_x.cpp`) | dopo `esp3dXstream.begin()`, se il client non è ancora avviato | impostare `esp3d_usb_cdc_on` su ON → `usbCdcDeviceClient.begin()`; OFF → solo `usb_cdc_device_init()` (la porta di log CDC #1 continua a funzionare). Un errore non fa fallire il boot |
| `ESP3DXStream` (`main/modules/gcode_host/esp3d_x_stream.cpp`) | il client di output è `usb_cdc_device` | `begin()` qualunque cosa dica `[ESP935]`; `end()` quando il client di output cambia |
| `[ESP935]ENABLE` | client non avviato | salva ON, poi `begin()` |
| `[ESP935]CLOSE` | | `end()` dopo l'invio della risposta (così un terminale sulla porta USB stessa la riceve) |

`begin()`: prima `end()`, `usb_cdc_device_init()`, limite della coda RX di 4096 byte, mutex RX / TX, poi il task `esp3d_usb_cdc_task` (`ESP3D_USB_CDC_DEVICE_TASK_SIZE`, `_PRIORITY`, `_CORE` dal `tasks_def.h` della scheda: 4096 byte, 5, core 0 sulle schede da 1.47"). Ogni percorso di errore distrugge ciò che è stato creato.

`end()`: ferma il loop del task, svuota entrambe le code, attende fino a 1 s che il task esca (dopodiché ne forza l'eliminazione), poi distrugge i mutex. Una chiamata dal task del client stesso (un comando elaborato dal task stesso) non attende: il loop vede `_isRunning == false` ed esce. Il driver TinyUSB resta installato.

### Loop del task

```mermaid
flowchart TD
    LOOP["esp3d_usb_cdc_task"] --> RD["readData()"]
    RD --> SES{"connected != _session?"}
    SES -->|sì| SC["sessionChanged()"]
    SES -->|no| READ
    SC --> READ["usb_cdc_device_read\n64 byte, attesa 10 ms"]
    READ --> OVR{"nuovi overrun?"}
    OVR -->|sì| LOST["avviso + esp3d_rx_buffer_lost()"]
    OVR -->|no| CON
    LOST --> CON{"connesso?"}
    CON -->|no| HD
    CON -->|sì| LINE["assemblaggio delle righe\ninvio alla coda RX"]
    LINE --> HD["handle()\n1 messaggio RX, fino a 8 messaggi TX\nkeep-alive del collegamento CNC"]
    HD --> LOOP
```

### Assemblaggio delle righe (`readData()`)

- Buffer statico `_line[ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE + 1]` (512 sulle schede da 1.47"): nessuna allocazione nel percorso RX.
- Una riga termina con `\n` o `\r`, oppure quando il buffer è pieno. Un carattere di terminazione isolato (seconda metà di `\r\n`, riga vuota) viene ignorato.
- Una riga parziale senza carattere di terminazione viene inviata dopo 1500 ms di inattività (`RX_FLUSH_TIME_OUT`), come fa telnet.
- **Solo canale comandi:** un byte realtime (vedi `esp3d_rx_is_line_start_realtime()`: `?` `!` `~` `0x18`, qualsiasi byte ≥ `0x80`, elenco di destinazioni) all'**inizio** di una riga viene inviato subito come messaggio realtime di un byte ad alta priorità (evita la coda dell'host gcode, vedi `docs/architecture/esp3d_message_priority_system.md`). All'interno di una riga resta un dato (un comando o una password possono contenere `!` o `?`). Nel ruolo di collegamento CNC questi byte sono output del controller, mai comandi.
- I comandi sono accettati solo all'interno di una sessione (DTR attivo).
- Gli overrun del driver (ring statico pieno mentre l'heap può essere in ordine) sono il caso B del modello di overflow ([esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)): `esp3d_rx_buffer_lost(usb_cdc_device)` elimina i comandi in coda di quella sorgente; sul collegamento CNC il flusso viene azzerato e gli stream si fermano (una risposta persa potrebbe essere un `ok`).

### Instradamento dei messaggi RX (`pushMsgToRxQueue()`)

1. Ammissione con memoria scarsa (`rxAdmit()`) prima di qualsiasi allocazione: una riga rifiutata viene scartata volutamente.
2. Autenticazione (solo quando `ESP3D_AUTHENTICATION_FEATURE` e non `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE`, solo canale comandi): ogni riga passa da `esp3dCommands.checkCommandChannelLine(_authLevel, ...)`. Un ospite può inviare solo comandi ESP; una riga rifiutata riceve `error: authentication required, use [ESP500] pwd=<password>`. Il livello viene mantenuto finché la porta non si chiude, con `[ESP500]LOGOUT` (`logout()`) o una password errata.
3. Destinazione del messaggio: `stream` sul canale comandi; `all_clients` sul collegamento CNC (broadcast dell'output del controller come quello del client seriale, così l'host gcode e le console lo ricevono). Origine `usb_cdc_device`, tipo `unique`.
4. Coda RX piena: i messaggi più vecchi vengono elaborati subito finché c'è spazio, poi un nuovo tentativo; un fallimento finale chiama `esp3d_rx_line_lost()`.

### Percorso TX

- `process(msg)`:
  - una risposta a un comando digitato su questa porta viene inviata subito (`sendOwnAnswer()`), altrimenti una risposta lunga farebbe sforare la coda;
  - **collegamento CNC**: accodato in base alla priorità, mai scartato per dimensioni (il controllo di flusso dell'host gcode limita il volume); un fallimento della coda chiama `esp3d_tx_line_lost()`;
  - **canale comandi, ospite**: solo risposte con origine `command`, nessuno stream della macchina né altre copie di monitoraggio;
  - **canale comandi**: la copia di monitoraggio viene scartata quando supererebbe il limite della coda TX (politica dell'osservatore, come telnet), contata e segnalata al massimo una volta al secondo (`USB CDC terminal too slow: N message(s) dropped`).
- `writeTxMsg()`: `usb_cdc_device_write(CDC #0, ..., 100 ms)`. Sul collegamento CNC, una scrittura parziale (l'host ha smesso di leggere, porta chiusa) chiama `esp3d_tx_line_lost()`: flusso azzerato, stream fermati, mai una riga G-code troncata in silenzio.
- `esp3dCommands` (`main/core/esp3d_commands.cpp`): i broadcast `all_clients` vengono copiati verso questo client finché un terminale è connesso, mai verso l'origine e mai quando `usb_cdc_device` è l'output CNC (le copie arriverebbero al controller come G-code).

### Sessioni (`sessionChanged()`)

Una variazione di `usb_cdc_device_connected(CDC #0)` (DTR attivo / non attivo, scollegamento, suspend) avvia una sessione pulita: riga parziale scartata, autenticazione riportata a ospite.

| Ruolo | Porta aperta | Porta chiusa |
|---|---|---|
| Canale comandi | Testo di benvenuto **solo nelle build di sviluppo** (`ESP3D_LOG`): il software host che apre la porta non deve ricevere testo non richiesto | Coda TX svuotata |
| Collegamento CNC | Timer di attività azzerati, comando di inizializzazione inviato, `connection_status` = `"C"` (`server_status` diventa `"C"` quando il controller risponde al comando di inizializzazione). Nessun testo di benvenuto | Coda TX svuotata, `connection_status` e `server_status` = `"?"` |

### Keep-alive del collegamento CNC (`handle()`, solo build con display)

Stessi valori del client `usb_serial`, perché l'host USB può mantenere la porta aperta mentre la macchina dietro di esso è spenta:

| Costante | Valore | Azione |
|---|---|---|
| `CNC_PING_INTERVAL` | 10 s senza dati ricevuti | `esp3dGcodeHandler.sendPingCommand()` |
| `CNC_INACTIVITY_TIMEOUT` | 30 s senza dati ricevuti (ciclo di homing di grblHAL: impostazione del timeout di homing se più lungo, `gcodeHostService.linkSilenceTimeoutMs()`) | `connection_status` e `server_status` = `"?"`, comando di inizializzazione riarmato; i dati ricevuti successivamente lo inviano di nuovo |

`sendInitCommand()` scrive `esp3dGcodeHandler.getInitCommand()` direttamente nella coda TX (non passando dall'host gcode), una volta per connessione; un comando di inizializzazione vuoto viene ignorato.

---

## Configurazione

| Elemento | Dove | Valore / regola |
|---|---|---|
| `USB_CDC_DEVICE_SERVICE` | `CMakeLists.txt` root | `OFF` come predefinito; ON nelle varianti di scheda da 1.47" |
| Regole di build | `cmake/sanity_check.cmake` | solo target ESP32-S2 / S3; la scheda deve attivarlo esplicitamente (`BOARD_USB_CDC_DEVICE_SUPPORTED`, connettore USB sui GPIO19/20 nativi con quei pin liberi); in esclusiva con `USB_SERIAL_SERVICE` (host e dispositivo condividono un unico controller OTG); richiede `ESP3D_LOG_BACKEND=5` |
| sdkconfig | `sdkconfig.usb_cdc_device` della scheda | aggiunto alla prima configurazione (pulire la directory di build per modificarlo); `TINYUSB_CDC_COUNT=2`, buffer CDC RX / TX 512, task sul core 0, console secondaria NONE |
| `esp3d_usb_cdc_on` | impostazione NVS, predefinito `1` (ON) | canale comandi all'avvio; `[ESP935]`, modificabile anche con `[ESP400]` / `[ESP401]` |
| `ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`, `_TASK_SIZE`, `_TASK_PRIORITY`, `_TASK_CORE` | `tasks_def.h` della scheda | 512 / 4096 / 5 / 0 sulle schede da 1.47" |

---

## Comandi e stato

| Comando / output | Effetto |
|---|---|
| `[ESP935]` | Mostra `ENABLED` / `DISABLED` e `Connected` / `Not connected` |
| `[ESP935]ENABLE` | Salva ON e avvia subito il client |
| `[ESP935]DISABLE` | Salva OFF: il client resta fermo dal prossimo avvio (il driver resta installato per la porta di log) |
| `[ESP935]CLOSE` | Ferma il client fino al prossimo avvio o a `ENABLE` |
| `[ESP950]USB-CDC` | Seleziona il dispositivo USB CDC come client di output CNC |
| `[ESP420]` | `usb_cdc`: `ON (connected)`, `ON (not connected)` oppure `OFF` |
| `[ESP500]LOGOUT` | Chiama `usbCdcDeviceClient.logout()` |
| TXT mDNS | `usb-cdc=enabled` (stesso slot di `usb`, vedi [mdns](mdns.md)) |
| Small UI | l'icona del link remoto mostra **USB** quando nessuna connessione WiFi / BT è attiva e un terminale è connesso (`ESP3DSmallUi`) |

Vedi [esp3d_commands](esp3d_commands.md) per il riferimento dei comandi.

---

## Note di progettazione

- **Nessuna allocazione nel percorso RX**: la ring del driver e il buffer di riga sono statici; solo l'`ESP3DMessage` viene allocato, dopo l'ammissione a bassa memoria.
- **Scritture limitate**: un terminale che mantiene la porta aperta senza leggere non blocca mai il task del client per più di `TX_TIMEOUT_MS` (100 ms) per messaggio e vengono inviati al massimo 8 messaggi TX per ciclo, così RX continua a essere servito.
- **Ring del driver da 1 KB**: contiene diverse righe di comando digitate o incollate. Lo streaming massivo di G-code dal PC non è un obiettivo del canale comandi.
- **Ciclo di vita globale del driver**: TinyUSB viene installato una volta e resta installato; `end()` ferma solo il client.

---

## Documentazione correlata

- [Communication_Transports](Communication_Transports.md) — tutti i trasporti, contratto condiviso
- [usb_serial](usb_serial.md) — trasporto USB host (OTG)
- [logging_backends](logging_backends.md) — backend di log 5 su CDC #1
- [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) — "Native USB Device"
- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md), [esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md) — schede che lo utilizzano

## Documenti di progettazione (repository)

- [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
