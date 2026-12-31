---
title: "Debugging e test"
---

# Debugging e test
File sorgente rilevanti

- [boards/pibot_pendant_v1_0/components/bsp/board_init.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/board_init.h)
- [boards/pibot_pendant_v1_0/components/bsp/control_event.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/control_event.h)
- [cmake/dev_tools.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake)
- [components/esp3d_log/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt)
- [components/esp3d_log/esp3d_log.c](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c)
- [components/esp3d_log/esp3d_log.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h)
- [components/esp3d_log/esp3d_log_backend.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log_backend.h)
- [components/esp3d_log/library.json](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/library.json)
- [docs/architecture/authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md?plain=1)
- [docs/features/features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md?plain=1)
- [docs/guides/esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md?plain=1)
- [main/display/components/panel_component.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp)
- [main/display/components/panel_component.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h)
- [main/modules/log/sd/esp3d_log_sd_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/sd/esp3d_log_sd_backend.cpp)
- [main/modules/log/uart2/esp3d_log_uart2_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/uart2/esp3d_log_uart2_backend.cpp)
- [main/modules/log/websocket/esp3d_log_websocket_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/websocket/esp3d_log_websocket_backend.cpp)
- [sdkconfig](https://github.com/luc-github/ESP3D-X/blob/main/sdkconfig)
- [tools/bt_client/fluidnc_ble.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/bt_client/fluidnc_ble.py)
- [tools/bt_client/fluidnc_bt.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/bt_client/fluidnc_bt.py)
- [tools/fonts/Conversions.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/Conversions.txt)
- [tools/fw_simulator/fluidnc.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fluidnc.py)
- [tools/fw_simulator/fw_simulator.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py)
- [tools/fw_simulator/grbl.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/grbl.py)

## Scopo e ambito

Questa pagina fornisce indicazioni pratiche per il debugging e il test del firmware PiBot CNC Pendant. Tratta il sistema di logging centralizzato, l'ispezione delle code di messaggi, la convalida delle sottoscrizioni ai valori, il debugging delle transizioni tra schermate e la risoluzione dei problemi del protocollo di comunicazione. Questi strumenti sono essenziali per mantenere la stabilità dell'interfaccia basata su LVGL e la comunicazione in tempo reale con i controller FluidNC/grblHAL.

---

## Sistema di logging

Il firmware utilizza un componente di logging specializzato, `esp3d_log`, che supporta l'output multiriga, i timestamp e i backend collegabili.

### Configurazione dei livelli di log

I livelli di log sono definiti in `esp3d_log.h` e configurati globalmente tramite `cmake/dev_tools.cmake`.

| Livello | Macro | Descrizione |
| --- | --- | --- |
| 0 | N/A | Logging disabilitato |
| 1 | `esp3d_log_e` | Solo messaggi di errore |
| 2 | `esp3d_log_w` | Avvisi ed errori |
| 3 | `esp3d_log_d` | Debug, avvisi ed errori |
| 4 | `esp3d_log` | Tutti i messaggi (Verbose) |

Sources:[components/esp3d_log/esp3d_log.h#28-32](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L28-L32)[cmake/dev_tools.cmake#37-44](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L37-L44)

### Implementazione del logging

La funzione di output principale `esp3d_log_output` gestisce la suddivisione in più righe e l'assemblaggio in un buffer finale. Antepone un'intestazione contenente il nome del file, il numero di riga e il nome della funzione [components/esp3d_log/esp3d_log.c#200-201](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L200-L201) L'accesso ai buffer di formattazione statici interni è protetto da `s_log_mutex` per garantire la thread-safety tra le attività dell'interfaccia e quelle di comunicazione [components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50)

```
// Example usage in code
esp3d_log_d("Initializing %s at baud %d", client_name, baud);
esp3d_log_e("Failed to allocate message buffer");
```

Il sistema include un'utility `esp3d_log_u64_to_str` (alias `U64_STR(x)`) perché alcune implementazioni di `printf` della libreria standard su ESP32 non supportano `%llu` [components/esp3d_log/esp3d_log.h#108-111](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L108-L111) Utilizza 4 buffer a rotazione per consentire più chiamate all'interno di una singola riga di log [components/esp3d_log/esp3d_log.c#100-102](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L100-L102)

Sources:[components/esp3d_log/esp3d_log.c#49-129](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L129)[components/esp3d_log/esp3d_log.h#108-118](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L108-L118)

### Configurazione avanzata e backend

Gli sviluppatori possono regolare il comportamento del logging in `cmake/dev_tools.cmake`:

- `ESP3D_LOG_TIMESTAMP`: antepone `[+SSSSs.MMM]` (secondi/ms dall'avvio) a ogni riga [cmake/dev_tools.cmake#56-57](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L56-L57)
- `DISABLE_COLOR_LOG`: attiva o disattiva i codici colore ANSI per i terminali seriali [cmake/dev_tools.cmake#50-51](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L50-L51)
- `ESP3D_LOG_BUFFER_SIZE`: imposta la dimensione massima di una riga di log formattata (512 byte predefiniti) [cmake/dev_tools.cmake#68-69](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L68-L69)
- `ESP3D_LOG_PREFIX`: il valore predefinito è `;` in modo che l'output di log inviato su una linea seriale CNC condivisa venga trattato come un commento dal firmware di destinazione [components/esp3d_log/esp3d_log.h#50-52](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L50-L52)

Il firmware supporta cinque backend selezionati in fase di compilazione tramite `ESP3D_LOG_BACKEND`[components/esp3d_log/esp3d_log.h#37-41](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L37-L41):

1. Seriale (0): output UART standard tramite `esp_log_write`[components/esp3d_log/CMakeLists.txt#25-26](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt#L25-L26)
2. Scheda SD (1): scrive i log sulla scheda SD [main/modules/log/sd/esp3d_log_sd_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/sd/esp3d_log_sd_backend.cpp#L1-L10)
3. UART2 (2): output su una porta UART secondaria [main/modules/log/uart2/esp3d_log_uart2_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/uart2/esp3d_log_uart2_backend.cpp#L1-L10)
4. Telnet (3): trasmette i log in streaming su una connessione Telnet [main/modules/log/telnet/esp3d_log_telnet_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/telnet/esp3d_log_telnet_backend.cpp#L1-L10)
5. WebSocket (4): trasmette i log in broadcast ai client WebSocket connessi [main/modules/log/websocket/esp3d_log_websocket_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/websocket/esp3d_log_websocket_backend.cpp#L1-L10)

Sorgenti:[cmake/dev_tools.cmake#59-69](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L59-L69)[components/esp3d_log/CMakeLists.txt#3-10](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt#L3-L10)[docs/guides/esp3d_log_guide.md#101-110](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md?plain=1#L101-L110)

---

## Debugging delle code di messaggi

### Panoramica dell'architettura delle code

Il sistema di comunicazione si basa su un'architettura a doppia coda (RX e TX) implementata nella classe base `ESP3DClient`.

Titolo: Entità di codice della coda di messaggi

```mermaid
flowchart TD
    subgraph Consumer
        GCODE["GcodeHandler"]
    end
    subgraph subGraph1 ["Classe base ESP3DClient"]
        RXQ["_rx_queue (std::deque)"]
        TXQ["_tx_queue (std::deque)"]
        RXM["_rx_mutex"]
        TXM["_tx_mutex"]
        ADDRX["addRxData()"]
        POPRX["popRx()"]
    end
    subgraph subGraph0 ["Implementazioni del trasporto"]
        SERIAL["ESP3DSerialClient"]
        USB["ESP3DUsbSerialClient"]
        BT["ESP3DBTSerialClient"]
        BLE["ESP3DBTBleClient"]
    end
    SERIAL --> ADDRX
    USB --> ADDRX
    ADDRX --> RXQ
    RXQ --> POPRX
    POPRX --> GCODE
    RXM -.-> RXQ
    TXM -.-> TXQ
```

Sorgenti:[main/core/esp3d_client.cpp#34-247](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L34-L247)[docs/architecture/connection_management.md#52-58](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md?plain=1#L52-L58)

### Ispezione dello stato della coda

Per diagnosticare ritardi nella comunicazione o comandi "bloccati", gli sviluppatori possono ispezionare le dimensioni delle code e l'uso della memoria con `getRxMsgsCount()` e `getTxMsgsCount()`[main/core/esp3d_client.cpp#114-147](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L114-L147)

---

## Debug delle sottoscrizioni dei valori

Il servizio `esp3dTftValues` è un sistema pub/sub per dati CNC in tempo reale (posizioni, override, stato).

Titolo: Flusso dei dati della sottoscrizione dei valori

```mermaid
flowchart LR
    subgraph subGraph2 ["Sottoscrittori UI"]
        JOG["JogScreen::on_value_changed"]
        STAT["StatusScreen::on_value_changed"]
    end
    subgraph subGraph1 ["Registro: ESP3DValues"]
        VAL_SET["set_value(ESP3DValuesIndex, value)"]
        MAP["_values_map"]
    end
    subgraph subGraph0 ["Origine dati"]
        PARSER["GcodeHandler::processStatus()"]
    end
    PARSER --> VAL_SET
    VAL_SET --> MAP
    MAP --> JOG
    MAP --> STAT
```

### Pattern di debugging comuni

1. Traccia le sottoscrizioni: registra ogni volta che una callback viene attivata, per assicurarti che il parser estragga i dati correttamente.
2. Verifica la disiscrizione: assicurati che `unsubscribe()` venga chiamata in `prepareForDestruction()`. Non farlo causa crash quando il sistema pub/sub tenta di chiamare un metodo su un oggetto schermata già eliminato [main/display/cnc/screens/jog_screen.cpp#1123-1161](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/jog_screen.cpp#L1123-L1161)

Fonti:[main/display/cnc/screens/jog_screen.cpp#1123-1161](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/jog_screen.cpp#L1123-L1161)[docs/architecture/connection_management.md#52-58](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md?plain=1#L52-L58)

---

## Debugging dei componenti dell'interfaccia: PanelComponent

Il `PanelComponent` gestisce gli elementi interattivi con la navigazione tramite encoder rotativo. Un problema comune è la "navigazione fantasma", in cui gli impulsi dell'encoder di una schermata precedente influenzano quella nuova. Il costruttore chiama esplicitamente `VirtualButtonsComponent::resetEncoderSteps()` per evitarlo [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)

### Debugging della modalità encoder

Il `PanelComponent` funziona in due modalità: `PANEL_NAVIGATION_MODE` e `PANEL_EDITING_MODE`[main/display/components/panel_component.h#34-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L35) Se un elemento non risponde all'encoder, controlla che `enableEncoderFor()` sia stata chiamata con la modalità corretta [main/display/components/panel_component.cpp#333-356](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L333-L356)

Fonti:[main/display/components/panel_component.cpp#29-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L29-L62)[main/display/components/panel_component.h#34-53](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L53)

---

## Strumenti di test

### Simulatore di firmware

La directory `tools/fw_simulator/` contiene script Python per simulare controller CNC (Marlin, Grbl, FluidNC). Questo consente di testare la pulsantiera senza hardware CNC fisico [tools/fw_simulator/fw_simulator.py#1-11](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L1-L11)

- `fw_simulator.py`: il punto di ingresso principale. Rileva le porte seriali e instrada il G-code verso la logica del firmware specifica [tools/fw_simulator/fw_simulator.py#12-32](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L12-L32)
- `fluidnc.py`: simula i report di stato di FluidNC e i comandi Jog.

Sources:[tools/fw_simulator/fw_simulator.py#1-75](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L1-L75)

### Sistema di build e strumenti di sviluppo

Il file `cmake/dev_tools.cmake` fornisce diversi flag per facilitare lo sviluppo:

- `NO_CONNECTION_LOCK`: impostato su `1` nelle build di sviluppo per mantenere l'interfaccia interattiva anche quando nessuna CNC è collegata [cmake/dev_tools.cmake#83-88](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L83-L88)
- `ESP3D_SNAPSHOT_FEATURE`: abilita l'API snapshot di LVGL per esportare le schermate sulla scheda SD [cmake/dev_tools.cmake#74-75](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L74-L75)
- `-Werror=unused-variable`: imposto a tempo di compilazione per garantire la pulizia del codice [cmake/dev_tools.cmake#11](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L11-L11)

Sources:[cmake/dev_tools.cmake#1-90](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L1-L90)

---

## Checklist per la risoluzione dei problemi

| Sintomo | Possibile causa | Passaggio di debug |
| --- | --- | --- |
| Interfaccia bloccata | Deadlock del mutex | Controlla l'uso di `s_log_mutex` nell'output di `esp3d_log` [components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50) |
| Crash al cambio di schermata | Unsubscribe mancante | Verifica che `esp3dTftValues.unsubscribe` venga chiamato in `prepareForDestruction`. |
| Dati di posizione obsoleti | Errore del parser | Usa `fw_simulator.py` per inviare stringhe di stato note e controlla l'output del log. |
| Nessuna comunicazione seriale | Baud non corrispondente | Verifica in `ESP3D_LOG` la presenza di "Serial initialized" e controlla le impostazioni NVS. |
| Clic fantasma dell'encoder | Buffer non svuotato | Assicurati che il costruttore di `PanelComponent` svuoti il buffer dell'encoder [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45) |

Fonti:[main/core/esp3d_client.cpp#42-80](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L42-L80)[main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)[cmake/dev_tools.cmake#83-88](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L83-L88)[components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50)
