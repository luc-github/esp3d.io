---
title: "cnc_shared"
---

# cnc_shared

## Panoramica

Il modulo **cnc_shared** (`main/display/cnc/`) è il livello condiviso dell'interfaccia utente CNC del firmware della pulsantiera. Implementa ogni schermata e componente **comune a tutti e tre i target di firmware CNC supportati** — FluidNC, grblHAL e grbl — così che i moduli specifici del firmware ([fluidnc_module](fluidnc_module.md), [grbl_module](grbl_module.md), [grblhal_module](grblhal_module.md)) debbano solo fornire il loro comportamento legato al protocollo (analisi dello stato, dialetti dei comandi, flussi di lavoro per file e sondaggio).

Contiene:

- **Le schermate dell'applicazione** (`screens/`) — l'interfaccia destinata all'operatore: jog, stato in tempo reale, macro, impostazioni, informazioni e stato del firmware
- **Il componente di stato del firmware** (`components/firmware_status.*`) — l'indicatore condiviso di connessione/stato alimentato dal sistema di valori in tempo reale
- **Definizioni condivise** — `esp3d_firmware_states.h` (l'enumerazione canonica degli stati della macchina mappata su colori/etichette) e `esp3d_system_translations_defs.inc` (traduzioni delle schermate)
- **Risorse per risoluzione** (`res_320_240/`, `res_480_272/`, `res_480_320/`, `res_800_480/`) — font, immagini e costanti del layout per ogni dimensione di display supportata

> **Modulo principale:** [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — cnc_shared si basa sul framework generico delle schermate ([ui_core](ui_core.md), [ui_components](ui_components.md)) e sui componenti riutilizzabili che esso fornisce (bottoni virtuali, menu circolare, menu a elenco, caselle di messaggio).

---

## Panoramica dell'architettura

```mermaid
flowchart TD
    MAIN["main_screen\nhub di navigazione (menu circolare)"]
    JOG["jog_screen\njog multi-asse"]
    STATUS["status_screen\nstato della macchina in tempo reale"]
    MACROS["macros_screen + macro_manager\nmacro G-code dell'utente"]
    SETTINGS["settings_screen + settings_list_screen\nimpostazioni del firmware"]
    INFO["information_screen\ninformazioni di sistema"]
    FWSTAT["firmware_status component\nindicatore di connessione e stato"]

    MAIN --> JOG
    MAIN --> STATUS
    MAIN --> MACROS
    MAIN --> SETTINGS
    MAIN --> INFO
    FWSTAT -.->|"feedback di stato / connessione"| STATUS
    FWSTAT -.-> MAIN

    subgraph FW["moduli specifici del firmware"]
        FLUIDNC["fluidnc_module"]
        GRBL["grbl_module"]
        GRBLHAL["grblhal_module"]
    end

    JOG & STATUS & MACROS & SETTINGS -->|"comandi / query"| FW
    FW -->|"report di stato analizzati"| FWSTAT
```

---

## Sottomoduli

### [firmware_status](firmware_status.md) — Componente di stato del firmware

Il componente condiviso (`components/firmware_status.*`) che segue lo stato del firmware CNC connesso: ciclo di vita della connessione, enumerazione degli stati della macchina (`esp3d_firmware_states.h`) e indicatore visivo di stato riutilizzato nelle schermate. Normalizza ciò che riporta ciascun target di firmware, così che l'interfaccia reagisca in modo identico sia che la macchina esegua FluidNC, grblHAL o grbl.

### [status_screen](status_screen.md) — Schermata di stato in tempo reale

La vista in tempo reale della macchina per l'operatore: posizioni degli assi (coordinate di lavoro/della macchina), override di avanzamento e del mandrino, stato attivo e avanzamento del lavoro in esecuzione. Si iscrive al sistema di valori in tempo reale, quindi si aggiorna in modo continuo man mano che i report di stato arrivano dal firmware: nessun ciclo di polling nell'interfaccia stessa.

### [jog_screen](jog_screen.md) — Schermata di jog

Interfaccia di jog multi-asse: selezione dell'asse, passi di distanza del jog, movimenti continui vs incrementali e controlli della velocità. Pensata per essere azionata sia tramite touch (bottoni virtuali) sia tramite encoder rotativo/bottoni fisici sulle schede che li prevedono, con emulazione dell'input a schermo sulle schede solo touch.

### [macro_system](macro_system.md) — Sistema di macro

Macro G-code definite dall'utente: `macro_manager.*` gestisce l'archiviazione e l'esecuzione delle sequenze di macro con nome, mentre `macros_screen.*` fornisce l'interfaccia a menu elenco per sfogliarle, avviarle e gestirle. Le macro vengono inviate al firmware attraverso la stessa pipeline dei comandi usata per l'input manuale.

### [settings](settings.md) — Schermate delle impostazioni

Gestione delle impostazioni del firmware: `settings_screen.*` per la modifica delle singole impostazioni (con convalida) e `settings_list_screen.*` per sfogliare l'elenco completo delle impostazioni esposte dal firmware (ad es. tramite il comando `ESP400` sui target in stile ESP3D). I valori vengono letti all'apertura della schermata e riscritti tramite il trasporto attivo.

### [navigation_screens](navigation_screens.md) — Schermate di navigazione e informazioni

La spina dorsale della navigazione: `main_screen.*`, l'hub centrale mostrato dopo l'avvio, dal quale si raggiunge ogni schermata delle funzionalità (menu circolare), e `information_screen.*`, che riporta le informazioni di sistema e del firmware (versioni, indirizzi IP, opzioni di build).

---

## Relazione con i moduli specifici del firmware

cnc_shared non contiene intenzionalmente alcuna logica di protocollo. La formattazione dei comandi, l'analisi dei report di stato, il trasferimento file, il sondaggio e i flussi di lavoro per il cambio utensile risiedono nei moduli per target:

- [fluidnc_module](fluidnc_module.md) — target FluidNC (`main/display/cnc/fluidnc/`)
- [grbl_module](grbl_module.md) — target grbl (`main/display/cnc/grbl/`)
- [grblhal_module](grblhal_module.md) — target grblHAL (`main/display/cnc/grblhal/`)

Le schermate condivise emettono comandi e consumano lo stato attraverso i livelli comuni di gestione del G-code e di trasporto del client (vedi [gcode_host](gcode_host.md) e [Communication_Transports](Communication_Transports.md)): è questo che consente a una singola implementazione di schermata di servire tutti e tre i dialetti del firmware.


## Documenti di progettazione (repository)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
- [grblhal](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/)
