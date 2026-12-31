---
title: "Modulo entry point"
---

# Modulo entry point

## Panoramica

Il **modulo entry point** è il ponte a file singolo tra il runtime ESP-IDF e l'intero firmware ESP3D-X. È costituito da `main/main.cpp`, che contiene solo la funzione obbligatoria `app_main()` richiesta da ESP-IDF. Tutta la logica di avvio reale viene delegata immediatamente a `ESP3DX::begin()`, rendendo questo modulo un gateway sottile ma architettonicamente significativo.

```cpp
// main/main.cpp  — the complete file
static ESP3DX myTft;
extern "C" void app_main(void) { myTft.begin(); }
```

La classe `ESP3DX` (definita in `main/core/includes/esp3d_x.h`, implementata in `main/core/esp3d_x.cpp`) orchestra l'avvio di ogni sottosistema in una sequenza rigorosa, ordinata in base alle dipendenze. Comprendere questa sequenza è essenziale per chiunque lavori sul comportamento di avvio, sull'attivazione delle funzionalità o sul budget di memoria.

---

## Architettura

### Posizione nel sistema

```mermaid
graph TD
    ESPIDF["ESP-IDF Runtime\n(lo scheduler FreeRTOS si avvia)"]
    MAIN["main/main.cpp\napp_main()"]
    ESP3DX["ESP3DX::begin()\nmain/core/esp3d_x.cpp"]

    BOARD["BSP: board_init()\nboards/&lt;target&gt;/components/bsp/"]
    NVS["NVS Flash\nPersistenza delle impostazioni"]
    SETTINGS["ESP3DSettings\nConfigurazione su NVS"]
    FS["Filesystem di flash\nFlash + SD opzionale"]
    VALUES["ESP3DValues\nStato di sistema osservabile"]
    UI["ESP3DXUi → tft_ui_task\nLVGL sul Core 1"]
    STREAM["ESP3DXStream\nPipeline GCode"]
    NETWORK["ESP3DXNetwork → networkTask\nWiFi / BT sul Core 0"]

    ESPIDF --> MAIN
    MAIN --> ESP3DX
    ESP3DX --> BOARD
    ESP3DX --> NVS
    NVS --> SETTINGS
    ESP3DX --> FS
    ESP3DX --> VALUES
    ESP3DX --> UI
    ESP3DX --> STREAM
    ESP3DX --> NETWORK
```

`app_main()` viene chiamato una volta dallo scheduler di ESP-IDF sul **Core 0** dopo che tutte le periferiche hardware sono pronte. È un simbolo con linkage `C` (`extern "C"`) perché il codice di avvio di ESP-IDF è in C, mentre il firmware è in C++.

---

## Relazioni tra i componenti

```mermaid
graph LR
    MAIN["main/main.cpp"]
    X["esp3d_x.h / esp3d_x.cpp\nESP3DX"]
    LOG["esp3d_log\nBackend di log seriale"]
    BSP["board_init.h\nBSP (specifico della scheda)"]
    NVS_LIB["nvs_flash (ESP-IDF)"]
    SETTINGS["esp3d_settings.h\nESP3DSettings"]
    FS["esp3d_flash.h / esp3d_sd.h\nFilesystem"]
    UPDATE["esp3d_update_service.h\nOTA + aggiornamento delle risorse"]
    VALUES["esp3d_values.h\nESP3DValues"]
    TRANS["esp3d_translation_service.h\nTraduzioni"]
    UI["esp3d_x_ui.h\nESP3DXUi"]
    STREAM["esp3d_x_stream.h\nESP3DXStream"]
    NET["esp3d_x_network.h\nESP3DXNetwork"]
    BUZZER["esp3d_sound.h"]
    SENSOR["esp3d_sensor.h"]
    LUA["EspLuaEngine"]
    CAM["camera.h"]

    MAIN -->|"istanzia &\nchiama begin()"| X
    X --> LOG
    X --> BSP
    X --> NVS_LIB
    X --> SETTINGS
    X --> FS
    X --> UPDATE
    X --> VALUES
    X --> TRANS
    X --> UI
    X --> STREAM
    X --> NET
    X -.->|"#if ESP3D_BUZZER_FEATURE"| BUZZER
    X -.->|"#if ESP3D_SENSOR_FEATURE"| SENSOR
    X -.->|"#if ESP3D_LUA_INTERPRETER_FEATURE"| LUA
    X -.->|"#if ESP3D_CAMERA_FEATURE"| CAM
```

Le linee tratteggiate rappresentano i sottosistemi **opzionali in fase di compilazione** controllati dai flag di funzionalità di CMake.

---

## Sequenza di inizializzazione (flusso di avvio)

`ESP3DX::begin()` viene eseguito nel task principale (Core 0) e segue un ordine sequenziale rigoroso. I passaggi contrassegnati come `[optional]` vengono compilati solo quando il corrispondente flag di funzionalità di CMake è abilitato.

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF Runtime
    participant MAIN as app_main()
    participant X as ESP3DX::begin()
    participant BSP as board_init()
    participant NVS as nvs_flash
    participant SET as ESP3DSettings
    participant FS as Flash / SD FS
    participant UPD as UpdateService
    participant VAL as ESP3DValues
    participant UI as ESP3DXUi
    participant STR as ESP3DXStream
    participant NET as ESP3DXNetwork

    IDF->>MAIN: app_main() [Core 0]
    Note over MAIN: Costruttore ESP3DX → esp3d_log_init()
    MAIN->>X: myTft.begin()

    X->>NVS: nvs_flash_init() [cancella se corrotto]
    X->>BSP: board_init() [LCD, touch, LVGL tick]
    X->>SET: isValidSettingsNvs() → legge o reset()

    Note over X: [opzionale] Buzzer, Lua, Sensori, USB, Camera

    X->>FS: flashFs.begin()
    X->>FS: sd.begin() [opzionale: SD_CARD_FEATURE]

    X->>UPD: detect() [opzionale: UPDATE_FEATURE]
    Note over UPD: Scansiona la SD per firmware/config/risorse - non le applica ancora

    X->>VAL: esp3dXValues.initialize()

    X->>UI: esp3dTranslationService.begin() + esp3dXui.begin() [opzionale: DISPLAY_FEATURE]
    Note over UI: Avvia tft_ui_task sul Core 1 (loop LVGL)

    alt Aggiornamento in sospeso [UPDATE_FEATURE]
        X->>UI: waitFirstFrameRendered(3000ms)
        X->>UPD: begin() → applica aggiornamento + riavvio
        Note over X: Restituisce false - il sistema si riavvia
    else Nessun aggiornamento
        X->>STR: esp3dXstream.begin() [pipeline GCode]
        X->>NET: esp3dXnetwork.begin() [opzionale: WIFI o BT]
        Note over NET: Avvia networkTask sul Core 0
        X-->>MAIN: return true
    end
```

### Osservazioni principali

| Passaggio | Note |
|---|---|
| `esp3d_log_init()` | Chiamato nel **costruttore** di `ESP3DX`, prima di `begin()`. Il backend del log seriale è attivo fin dalla primissima riga. |
| `board_init()` | Specifico del BSP. Inizializza il pannello del display, il controller touch, il timer tick di LVGL e qualsiasi GPIO specifico della scheda. Vedi la [documentazione dei Board Support Packages](Board_Support_Packages.md). |
| Convalida NVS | Se NVS è corrotto o con una versione non corrispondente, viene chiamato `ESP3DSettings::reset()` per ripristinare i valori predefiniti di fabbrica prima che qualsiasi altro componente legga dalle impostazioni. |
| `esp3dXValues.initialize()` | Eseguito sempre, indipendentemente dal flag di funzionalità del display. Il codice di rete e CNC può chiamare `set_value` / `get_value` anche nelle build senza interfaccia. |
| `esp3dXui.begin()` | Ritorna immediatamente dopo aver creato `tft_ui_task`. L'interfaccia UI viene eseguita in modo indipendente sul **Core 1**. Il task che chiama la funzione si blocca solo quando è presente un aggiornamento in sospeso. |
| Percorso di aggiornamento | Se viene rilevato un aggiornamento, `begin()` attende che la schermata di aggiornamento diventi visibile (`waitFirstFrameRendered`), applica l'aggiornamento e poi **restituisce `false`**. Il sistema si riavvia. Il percorso di avvio normale non viene mai eseguito. |
| `esp3dXnetwork.begin()` | Crea `networkTask`, che inizializza lo stack TCP/IP (`esp_netif_init`) e avvia WiFi o Bluetooth a seconda della configurazione della build. WiFi e Bluetooth si escludono a vicenda (vincolo hardware). |

---

## Riepilogo dei flag di funzionalità

Il comportamento del punto di ingresso cambia notevolmente a seconda dei flag impostati in fase di compilazione in `CMakeLists.txt`:

```mermaid
graph TD
    FLAGS["Flag delle funzionalità CMake"]
    DISPLAY["ESP3D_DISPLAY_FEATURE\n→ task UI, traduzioni,\n  aggiornamento schermo"]
    UPDATE["ESP3D_UPDATE_FEATURE\n→ rilevamento e\n  applicazione aggiornamento SD prima dell'avvio normale"]
    WIFI["ESP3D_WIFI_FEATURE\n→ networkTask con stack TCP/IP"]
    BT["ESP3D_BT_SERIAL_FEATURE /\nESP3D_BT_BLE_FEATURE\n→ networkTask con Bluetooth\n(mutuamente esclusivo con WiFi)"]
    SD["ESP3D_SD_CARD_FEATURE\n→ init FS SD, rilevamento aggiornamenti"]
    USB["ESP3D_USB_SERIAL_FEATURE\n→ init/deinit host USB OTG"]
    BUZZER["ESP3D_BUZZER_FEATURE\n→ modulo sonoro (esp3d_sound)"]
    SENSOR["ESP3D_SENSOR_FEATURE\n→ sensor.begin()"]
    LUA["ESP3D_LUA_INTERPRETER_FEATURE\n→ lua_interpreter.begin()"]
    CAM["ESP3D_CAMERA_FEATURE\n→ camera.begin()"]

    FLAGS --> DISPLAY
    FLAGS --> UPDATE
    FLAGS --> WIFI
    FLAGS --> BT
    FLAGS --> SD
    FLAGS --> USB
    FLAGS --> BUZZER
    FLAGS --> SENSOR
    FLAGS --> LUA
    FLAGS --> CAM
```

Vedi `cmake/features.cmake` per le definizioni delle macro e `cmake/sanity_check.cmake` per le regole di esclusione reciproca (ad es. WiFi + BT, socket client + WebUI).

**Sorgenti di `main/CMakeLists.txt` (a14):**

- `TFT_UI_SERVICE` con `UI_TIER` = `SMALL` compila solo `display/small_ui` (dashboard autonoma delle schede da 1.47", nulla della UI della pulsantiera); qualsiasi altro tier compila la UI completa della pulsantiera.
- `USB_CDC_DEVICE_SERVICE` aggiunge `modules/usb_cdc_device` (client di dispositivo USB CDC, vedi [Communication_Transports.md](Communication_Transports.md)).
- `ESP3D_LOG_BACKEND` = 5 aggiunge `modules/log/usb_cdc` (vedi [logging_backends.md](logging_backends.md)).

---

## Topologia dei task FreeRTOS dopo l'avvio

Quando `begin()` termina correttamente, il sistema si stabilizza nella seguente disposizione dei task:

```mermaid
graph LR
    subgraph "Core 0"
        MAIN_TASK["main task\n(app_main termina,\nil task viene eliminato)"]
        NET_TASK["networkTask\n(ESP3DXNetwork)"]
        STREAM_TASK["streamTask\n(ESP3DXStream)"]
        SERIAL_TASK["esp3d_serial_rx_task\n(opzionale)"]
        USB_TASK["usb_lib_task\n(opzionale)"]
        CAM_TASK["Camera task\n(opzionale)"]
    end

    subgraph "Core 1"
        UI_TASK["tft_ui_task\n(handler LVGL)"]
    end

    subgraph Stato condiviso
        VALUES_SYS["ESP3DValues\n(protetto da mutex)"]
        SETTINGS_SYS["ESP3DSettings\n(NVS)"]
    end

    NET_TASK <--> VALUES_SYS
    STREAM_TASK <--> VALUES_SYS
    UI_TASK <--> VALUES_SYS
    NET_TASK <--> SETTINGS_SYS
    UI_TASK <--> SETTINGS_SYS
```

> ⚠️ **Vincolo critico**: LVGL è a thread singolo e viene eseguito esclusivamente sul **Core 1** all'interno di `tft_ui_task`. Tutti gli altri task non devono mai chiamare direttamente le API di LVGL. I dati condivisi vengono scambiati tramite `ESP3DValues` (osservabile, protetto da mutex). Consulta la [documentazione su Framework UI e schermate](UI_Framework_and_Screens.md) per il modello completo di threading di LVGL.

---

## Dettagli sul percorso di avvio per l'aggiornamento

Quando viene rilevato un aggiornamento del firmware o delle risorse sulla scheda SD, la sequenza di avvio si discosta dal funzionamento normale:

```mermaid
flowchart TD
    A["begin() viene avviato"] --> B[Inizializzazione FS + SD]
    B --> C{SD disponibile?}
    C -- No --> D[Salta il rilevamento aggiornamenti]
    C -- Sì --> E["UpdateService::detect()"]
    E --> F{Aggiornamento trovato?}
    F -- No --> D
    D --> G["esp3dXValues.initialize()"]
    G --> H["esp3dXui.begin()"]
    H --> I["esp3dXstream.begin()"]
    I --> J["esp3dXnetwork.begin()"]
    J --> K[return true - funzionamento normale]

    F -- Sì --> L["esp3dXValues.initialize()"]
    L --> M["esp3dXui.begin()\nmostra update_screen"]
    M --> N[waitFirstFrameRendered 3000ms]
    N --> O["UpdateService::begin()\napplica firmware / risorse / configurazione"]
    O --> P{Successo?}
    P -- Sì --> Q[waitUpdateCompletionRendered\n+ ritardo fisso]
    P -- No --> Q
    Q --> R[Riavvio del sistema]
    R --> A
```

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [Piattaforma e infrastruttura core](Core_Platform_and_Infrastructure.md) | Definisce `ESP3DX`, `ESP3DSettings`, `ESP3DValues`, `ESP3DCommands` e il sistema di logging inizializzato all'avvio |
| [Pacchetti di supporto della scheda](Board_Support_Packages.md) | `board_init()` chiamato direttamente in `begin()` — fornisce display, touch e tick LVGL per ogni target hardware |
| [Framework UI e schermate](UI_Framework_and_Screens.md) | `ESP3DXUi::begin()` avvia il task LVGL; il punto di ingresso vincola il flusso di aggiornamento a `waitFirstFrameRendered` |
| [Integrazione del firmware CNC](CNC_Firmware_Integration.md) | `ESP3DXStream::begin()` avvia il task della pipeline GCode dopo il controllo di aggiornamento |
| [Rete e servizi web](Network_and_Web_Services.md) | `ESP3DXNetwork::begin()` genera il task di rete (WiFi o Bluetooth, esclusivo della build) |
| [Archiviazione e configurazione](Storage_and_Configuration.md) | I filesystem flash e SD vengono inizializzati all'inizio di `begin()`, prima di qualsiasi servizio che legge file |
| [Driver periferiche hardware](Hardware_Peripheral_Drivers.md) | Driver di basso livello utilizzati da `board_init()` per display, touch, encoder e buzzer |
