---
title: "Piattaforma principale e infrastruttura"
---

# Piattaforma principale e infrastruttura

## Scopo

`Core_Platform_&_Infrastructure` è il livello fondamentale del firmware della pulsantiera CNC ESP3D-X. Gestisce l'intero ciclo di vita del firmware, dal punto di ingresso `app_main` di ESP-IDF fino all'inizializzazione di tutti i sottosistemi, e fornisce i servizi condivisi di cui dipendono tutti gli altri moduli: impostazioni persistenti, il bus di messaggi tra moduli, il dispatcher di comandi `[ESPxxx]`, un sistema osservabile di stato di runtime, un sottosistema di logging strutturato con backend collegabili, un servizio di traduzione multilingua e un sistema centralizzato di tracciamento dell'attività dell'utente. Tutti gli altri moduli (UI, integrazione CNC, rete, trasporti) si basano sui servizi definiti qui.

---

## Architettura

### Composizione dei moduli

```mermaid
graph TB
    subgraph CPI["Piattaforma e infrastruttura principali"]
        direction TB
        EP["entry_point\nmain/main.cpp\napp_main()"]
        CORE["esp3d_core\nmain/core/\nESP3DX · Impostazioni · Messaggi\nComandi · HAL · utilità LVGL"]
        CMD["esp3d_commands\nmain/core/commands/\nESP0…ESP950 handler"]
        LOG["esp3d_log\ncomponents/esp3d_log/\nMacro · Backend · Hook"]
        VAL["values\nmain/modules/values/\nESP3DValues bus osservabile"]
        ACT["esp3d_activity_manager\ncomponents/esp3d_activity_manager/\nRilevamento input · Timeout di inattività"]
        TRANS["translations\nmain/modules/translations/\nESP3DTranslationService\nFormato blob LNG1"]
    end

    EP --> CORE
    CORE --> CMD
    CORE --> LOG
    CORE --> VAL
    CORE --> TRANS
    ACT --> VAL
    CMD --> VAL
    CMD --> CORE
```

### Sequenza di inizializzazione

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF Runtime
    participant EP  as app_main()
    participant X   as ESP3DX::begin()
    participant NVS as nvs_flash
    participant BSP as board_init()
    participant SET as ESP3DSettings
    participant LOG as esp3d_log_init()
    participant VAL as ESP3DValues
    participant TR  as ESP3DTranslationService
    participant UI  as ESP3DXUi (LVGL task Core 1)
    participant STR as ESP3DXStream
    participant NET as ESP3DXNetwork

    IDF->>EP: app_main() [Core 0]
    EP->>X: ESP3DX::begin()
    X->>LOG: esp3d_log_init()
    X->>NVS: nvs_flash_init()
    X->>BSP: board_init() - display, touch, tick di LVGL
    X->>SET: validare schema NVS / reset() se necessario
    X->>VAL: initialize() - allocare il buffer pool
    X->>TR: begin() - bloccare il blob LNG1 dalla partizione
    X->>UI: begin() - avviare tft_ui_task sul Core 1
    X->>STR: begin() - pipeline GCode
    X->>NET: begin() - networkTask WiFi o BT
```

### Layout dei task FreeRTOS dopo l'avvio

```mermaid
graph LR
    subgraph "Core 0"
        NET["networkTask\nESP3DXNetwork"]
        STR["streamTask\nESP3DXStream"]
        SER["esp3d_serial_rx_task"]
    end
    subgraph "Core 1"
        UI["tft_ui_task\ngestore LVGL"]
    end
    subgraph "Servizi condivisi"
        VAL2["ESP3DValues\n(osservabile, protetto da mutex)"]
        SET2["ESP3DSettings\n(NVS)"]
        LOG2["esp3d_log\n(protetto da mutex)"]
    end
    NET <--> VAL2
    STR <--> VAL2
    UI  <--> VAL2
    NET <--> SET2
    UI  <--> SET2
```

### Flusso di dati del bus dei messaggi

```mermaid
flowchart TD
    SERIAL["Task RX seriale"] -->|ESP3DMessage| CMD2["ESP3DCommands\nprocess()"]
    BT["Task RX BT"]         -->|ESP3DMessage| CMD2
    HTTP["Handler HTTP"]      -->|ESP3DMessage| CMD2
    CMD2 -->|"[ESPxxx] → esegui"| HANDLER["Handler ESPxxx"]
    CMD2 -->|"GCode → inoltro"| GCODE["Host GCode"]
    HANDLER -->|"dispatch() normale"| TXQ["Coda TX di destinazione (indietro)"]
    HANDLER -->|"dispatch() alto"| TXF["Coda TX di destinazione (avanti)"]
    TXQ --> TX["Trasporto TX"]
    TXF --> TX
```

### Flusso di aggiornamento dei valori osservabili

```mermaid
sequenceDiagram
    participant T as Task di trasporto (Core 0)
    participant V as ESP3DValues
    participant Q as Coda di aggiornamento (30 slot)
    participant L as Task LVGL (Core 1)
    participant CB as Callback schermata

    T->>V: set_value(index, "1.234", Update)
    V->>Q: Accodamento (o sostituzione del duplicato)
    loop a ogni tick di LVGL
        L->>V: handle()
        V->>Q: estrazione dalla coda → scrittura nel pool di buffer
        V->>V: copia istantanea della lista dei sottoscrittori
        V->>CB: chiamata delle callback (fuori dal mutex)
        CB->>CB: aggiornamento del widget LVGL (sicuro sul Core 1)
    end
```

---

## Riferimento dei sottomoduli

| Sottomodulo | Percorso | Ruolo |
|---|---|---|
| `entry_point` | `main/main.cpp` | Bridge `app_main` sottile → `ESP3DX::begin()` |
| `esp3d_core` | `main/core/` | `ESP3DX`, `ESP3DSettings`, `ESP3DJsonSettings`, `ESP3DClient`/`ESP3DMessage`, `ESP3DCommands`, `esp3d_hal`, utility per lo snapshot LVGL, cronologia dei messaggi di sistema, helper per stringhe |
| `esp3d_commands` | `main/core/commands/` | Implementazioni dei handler di `[ESP0]`–`[ESP950]` |
| `esp3d_log` | `components/esp3d_log/` | Macro con filtro di severità (`esp3d_log`, `_d`, `_w`, `_e`), output serializzato da mutex, 5 backend collegabili, API di hook a runtime |
| `values` | `main/modules/values/` | Bus pub/sub `ESP3DValues` — pool a blocco singolo, coda di aggiornamento circolare, liste collegate dei sottoscrittori, tutte le callback sul Core 1 |
| `esp3d_activity_manager` | `components/esp3d_activity_manager/` | Aggregazione degli input BSP → timeout di inattività → dissolvenza/sveglia della retroilluminazione, soppressione del primo touch |
| `translations` | `main/modules/translations/` | `ESP3DTranslationService` — ricerca binaria del blob LNG1 nella memoria flash mappata, fallback `.rodata` in inglese, aggiornamento del pacchetto lingua su scheda SD |

---

## Vincoli principali

| Vincolo | Dettaglio |
|---|---|
| LVGL esegue solo sul **Core 1** | Non chiamare mai le API LVGL dai task del Core 0 o dalle ISR |
| `ESP3DValues::handle()` chiamato dal task LVGL | Tutte le callback dei sottoscrittori sono quindi sicure per l'interfaccia |
| Le macro di log compilano a zero con `ESP3D_LOG=0` | Avvolgere sempre in `{}` per evitare un `if` pendente quando il logging viene rimosso |
| Scritture NVS serializzate da un mutex | Non ricorsivo; non chiamare mai `write` dall'interno di una callback di lettura |
| Allocazione a blocco singolo del pool di buffer | Riduce al minimo la frammentazione dell'heap su ~10 KB di heap disponibile (modalità BT) |
| `std::string` vietata nei percorsi critici | Usare `snprintf` in buffer fissi; proteggere qualsiasi `std::string` con `try/catch(std::bad_alloc)` |

---

## Riferimenti alla documentazione

| Documento | Contenuto |
|---|---|
| `docs/guides/esp32_memory_constraints.md` | Manuale sulla frammentazione dell'heap; budget di RAM nel caso peggiore per configurazione |
| `docs/guides/esp3d_log_guide.md` | Livelli delle macro di log, selezione del backend, registrazione degli hook a runtime |
| `docs/architecture/connection_management.md` | Come i transport impostano i valori osservabili `connection_status` e `server_status` |
| `docs/architecture/gcode_host_architecture.md` | Come i handler GCode scrivono i valori CNC in `ESP3DValues` |
| `docs/architecture/screens_architecture.md` | Come le schermate dell'interfaccia si sottoscrivono ai valori e rispondono tramite callback |
| `docs/ui_resources/development.md` | Formato della partizione `ui_resources`; pipeline dei blob di font/immagini/lingue |
| `docs/features/feature_resource_matrix.md` | Matrice di compatibilità dei flag delle funzionalità; regole di esclusione reciproca |
| `cmake/sanity_check.cmake` | Applicazione dei vincoli sui flag delle funzionalità in fase di build |

## Documenti di progettazione (repository)

- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
