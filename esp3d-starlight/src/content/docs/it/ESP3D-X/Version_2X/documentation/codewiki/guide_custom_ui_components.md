---
title: "Creazione di componenti UI personalizzati"
---

# Creazione di componenti UI personalizzati
File sorgente di riferimento

- [boards/pibot_pendant_v1_0/components/bsp/board_init.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/board_init.h)
- [boards/pibot_pendant_v1_0/components/bsp/control_event.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/control_event.h)
- [cmake/dev_tools.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake)
- [components/esp3d_log/esp3d_log.c](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c)
- [components/esp3d_log/esp3d_log.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h)
- [components/esp3d_log/library.json](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/library.json)
- [main/display/components/panel_component.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp)
- [main/display/components/panel_component.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h)
- [main/display/screens/generic_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp)
- [main/display/screens/generic_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h)
- [sdkconfig](https://github.com/luc-github/ESP3D-X/blob/main/sdkconfig)
- [tools/fonts/Conversions.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/Conversions.txt)

## Scopo e ambito

Questa guida illustra i modelli e le pratiche consigliate per creare componenti UI riutilizzabili nel firmware del pulsantiera CNC PiBot. I componenti sono elementi UI autonomi che possono essere integrati in più schermate, garantendo un comportamento e un aspetto coerenti nell'intera applicazione.

Questo documento si concentra sull'architettura dei componenti, sulla gestione del ciclo di vita e sui modelli di integrazione. Per informazioni sulla creazione di schermate complete dell'applicazione, consulta **11.2 Adding New Screens**. Per i fondamenti del framework UI, consulta **2.4 UI Layer** e **7.1 UIManager**

---

## Panoramica dell'architettura dei componenti

Il firmware fornisce diversi modelli per creare componenti UI, a seconda della loro complessità e della necessità di gestire l'input dell'encoder. `PanelComponent` è un contenitore specializzato per elementi interattivi che supporta sia la modalità di navigazione sia quella di modifica.

```mermaid
flowchart LR
    subgraph subGraph2 ["Supporto dei componenti"]
        UIMGR["UIManager (esp3d_ui.h) singleton ui_manager"]
        COMPTYPE["Enum ComponentType virtual_buttons circular_menu panel firmware_status"]
    end
    subgraph subGraph1 ["Componenti riutilizzabili"]
        VBUTTONS["VirtualButtonsComponent (virtual_buttons_component.h) interfaccia a 3 pulsanti"]
        CMENU["CircularMenuComponent (circular_menu_component.h) Menu di navigazione radiale"]
        PANEL["PanelComponent (panel_component.h) Elenco di elementi con modalità di modifica"]
        FWSTATUS["FirmwareStatusComponent (firmware_status.h) Indicatore di stato"]
    end
    subgraph subGraph0 ["Classi base"]
        ROTARY["RotaryBaseComponent (rotary_base_component.h) Gestore astratto dell'encoder"]
        GENERIC["GenericScreen (generic_screen.h) Classe base per le schermate"]
    end
    ROTARY -.-> CMENU
    ROTARY -.-> PANEL
    GENERIC --> VBUTTONS
    GENERIC --> CMENU
    GENERIC --> PANEL
    VBUTTONS --> UIMGR
    CMENU --> UIMGR
    PANEL --> UIMGR
    FWSTATUS --> UIMGR
    UIMGR --> COMPTYPE
    GENERIC --> UIMGR
```

Gerarchia dell'architettura dei componenti

Fonti:

- [main/display/components/panel_component.h#56-65](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L56-L65)
- [main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)
- [main/display/components/panel_component.cpp#52-56](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L52-L56)

---

## Tipi di componenti e relativi ruoli

| Tipo di componente | Classe base | Scopo | Registrazione richiesta |
| --- | --- | --- | --- |
| `VirtualButtonsComponent` | Nessuna | Interfaccia a 3 pulsanti con input hardware/virtuale | Sì |
| `CircularMenuComponent` | `RotaryBaseComponent` | Menu di navigazione radiale con encoder | Sì |
| `PanelComponent` | `RotaryBaseComponent` | Griglia/elenco di elementi con modalità di focus e modifica | Sì |
| `FirmwareStatusComponent` | Nessuna | Indicatore di stato con gestore di clic | Sì |
| `GenericScreen` | Nessuna | Classe base che fornisce un contenitore e un layout di pulsanti standard | Sì |

Fonti:

- [main/display/components/panel_component.cpp#30-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L62)
- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/components/panel_component.h#38-44](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L38-L44)

---

## Modello del ciclo di vita dei componenti

Tutti i componenti seguono un ciclo di vita di distruzione standardizzato in due fasi, per garantire una pulizia sicura in presenza di eventi asincroni e di transizioni di schermata.

```mermaid
stateDiagram-v2
    state "Componente gestisce gli eventi risponde all'input dell'encoder aggiorna il display" as Active----note
    state "Blocca nuovi eventi Flag di sicurezza per le callback Previene le race condition" as CleanupPhase----note
```

Macchina a stati del ciclo di vita del componente

Sources:

- [main/display/components/panel_component.cpp#65-72](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L65-L72)
- [main/display/components/panel_component.cpp#143-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L143-L150)
- [main/display/screens/generic_screen.cpp#55-60](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L55-L60)

### Flag del ciclo di vita

Ogni componente mantiene diversi flag per tracciare il proprio stato:

| Flag | Scopo | Impostato durante |
| --- | --- | --- |
| `is_valid_` | Il componente è operativo | Costruttore (dopo il setup) [main/display/components/panel_component.cpp#58](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L58-L58) |
| `is_prepared_for_destruction_` | Distruzione avviata, blocca gli eventi | `prepareForDestruction()`[main/display/components/panel_component.cpp#67](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L67-L67) |
| `transition_in_progress_` | Flag statico per impedire cambi di schermata concorrenti | Costruttore di `GenericScreen` [main/display/screens/generic_screen.cpp#60](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L60-L60) |

Sources:

- [main/display/components/panel_component.h#146-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L146-L150)
- [main/display/screens/generic_screen.h#35-42](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L35-L42)

---

## Il pattern PanelComponent

`PanelComponent` è un componente potente e riutilizzabile, usato nelle schermate che richiedono la selezione di elementi e la regolazione dei valori. Gestisce una raccolta di oggetti `PanelItem`, ciascuno dei quali può essere messo a fuoco o modificato usando l'encoder rotativo.

### Sistema di callback unificato

Il `PanelComponent` usa un `panel_callback_t` per notificare alla schermata genitore i cambi di stato, come l'acquisizione del focus o gli aggiornamenti dei valori.

```
// panel_component.h
typedef void (*panel_callback_t)(int32_t item_id,
                                 PanelCallbackType type,
                                 const std::string &value,
                                 int32_t direction);
```

Sources:

- [main/display/components/panel_component.h#50-53](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L50-L53)
- [main/display/components/panel_component.cpp#30-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L35)

### Gestione interattiva degli elementi

Gli elementi vengono aggiunti al panel con un elenco di valori possibili. Il componente gestisce la scansione di questi valori e gli aggiornamenti visivi.

- `addItem()`: Aggiunge un oggetto LVGL all'elenco gestito. Configura gli eventi touch e i flag se l'elemento è modificabile [main/display/components/panel_component.cpp#75-118](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L75-L118)
- `setFocusedItem()`: Sposta il focus visivo e la destinazione dell'encoder su un ID specifico [main/display/components/panel_component.cpp#218-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L218-L232)
- `updateItemText()`: Permette alla schermata genitore di aggiornare il testo dell'etichetta (utile per le traduzioni) [main/display/components/panel_component.cpp#234-242](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L234-L242)
- `disableItem()`: Salta gli elementi durante la navigazione e applica `LV_STATE_DISABLED` all'oggetto LVGL [main/display/components/panel_component.cpp#184-216](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L184-L216)

Sources:

- [main/display/components/panel_component.cpp#75-127](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L75-L127)
- [main/display/components/panel_component.h#70-90](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L70-L90)

---

## Creazione di un componente controllato dall'encoder

I componenti che rispondono all'input dell'encoder rotativo dovrebbero ereditare da `RotaryBaseComponent`.

```mermaid
flowchart LR
    subgraph subGraph1 ["Implementazione concreta"]
        PANEL["PanelComponent"]
        PROCESS["processEncoderStep() override Gestisce la logica Nav vs Edit"]
    end
    subgraph subGraph0 ["Contratto di RotaryBaseComponent"]
        ABSTRACT["RotaryBaseComponent (rotary_base_component.h)"]
        PURE["pure virtual: processEncoderStep()"]
    end
    PANEL -.-> ABSTRACT
    PANEL --> PROCESS
```

Architettura del componente encoder

Sources:

- [main/display/components/panel_component.h#56-57](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L56-L57)
- [main/display/components/panel_component.h#159](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L159-L159)

### Implementazione di processEncoderStep

L'implementazione deve eseguire l'override di `processEncoderStep` per definire come le rotazioni in senso orario/antiorario influenzano lo stato del componente. `PanelComponent` utilizza due modalità: `PANEL_NAVIGATION_MODE` per lo scorrimento tra gli elementi e `PANEL_EDITING_MODE` per la modifica dei valori [main/display/components/panel_component.h#34-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L35)

Sources:

- [main/display/components/panel_component.cpp#244-290](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L244-L290)

---

## Integrazione con GenericScreen

`GenericScreen` fornisce una base per le schermate che richiedono un layout standard a 3 pulsanti in basso, gestito da `VirtualButtonsComponent`. Crea anche un `container_` standard per il contenuto principale dell'interfaccia.

```mermaid
sequenceDiagram
    participant Screen as GenericScreen
    participant VBtn as VirtualButtonsComponent
    participant UIMgr as UIManager
    Screen->>VBtn: "new VirtualButtonsComponent(screen | configs)"
    VBtn->>UIMgr: "registerComponent(host_screen | virtual_buttons | this)"
    VBtn-->>Screen: "restituisce l'istanza"
    Screen->>UIMgr: "registerComponent(host_screen | generic_screen | this)"
```

Integrazione del componente GenericScreen

Sources:

- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/screens/generic_screen.cpp#129-141](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L129-L141)

## Buone pratiche

### 1. Sicurezza della memoria (std::nothrow)

I costruttori dovrebbero usare `std::nothrow` per le allocazioni dinamiche, per impedire che eccezioni non gestite blocchino il task LVGL.

- Riferimento:`GenericScreen` alloca `virtual_buttons_` usando `std::nothrow`[main/display/screens/generic_screen.cpp#147-148](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L148)

### 2. Gestione del buffer dell'encoder

Quando si crea un nuovo componente che usa l'encoder, svuotare il buffer fisico dell'encoder per impedire impulsi "fantasma" provenienti dalle schermate precedenti.

- Riferimento:`VirtualButtonsComponent::resetEncoderSteps()` viene chiamato nel costruttore di `PanelComponent` [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)

### 3. Navigazione reattiva

Impostare limiti appropriati di debounce e di accumulo per la gestione dell'encoder, in modo che l'interfaccia risulti reattiva ma stabile.

- Riferimento:`PanelComponent` imposta una soglia di debounce di 50ms e limiti da -10 a 10 [main/display/components/panel_component.cpp#48-49](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L48-L49)

### 4. Registrazione dei componenti

Registrare sempre i componenti con `UIManager` nel costruttore e annullare la registrazione in `prepareForDestruction()`. Questo consente al sistema dell'interfaccia di gestire correttamente il ciclo di vita del componente.

- Riferimento:chiamata a `ui_manager.registerComponent()` in [main/display/components/panel_component.cpp#52-56](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L52-L56)

Fonti:

- [main/display/components/panel_component.cpp#30-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L62)
- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/components/panel_component.h#1-20](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L1-L20)
