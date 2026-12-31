---
title: "Aggiunta di nuove schermate"
---

# Aggiunta di nuove schermate
File sorgente pertinenti

- [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp)
- [main/display/cnc/fluidnc/screens/esp3d_screen_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h)
- [main/display/cnc/fluidnc/screens/files_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp)
- [main/display/cnc/grblhal/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/grblhal/screens/esp3d_screen_type.cpp)
- [main/display/esp3d_screen_transition.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h)
- [main/display/esp3d_translations_init.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp)
- [main/display/esp3d_translations_list.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h)
- [main/display/screens/generic_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp)
- [main/display/screens/generic_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h)
- [tools/language_packs/template.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng)
- [tools/language_packs/ui_fr-fr.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng)

Questa guida fornisce un processo passo per passo per aggiungere nuove schermate dell'applicazione al firmware PiBot CNC Pendant. Copre i requisiti tecnici, la struttura del codice e i punti di integrazione necessari per creare una schermata funzionante che si integri con il framework dell'interfaccia web esistente.

Per informazioni sulla gestione del ciclo di vita delle schermate e sulle classi base, vedi **7.2. Gestione del ciclo di vita delle schermate** Per i dettagli sui componenti riutilizzabili che possono essere integrati nelle schermate, vedi **8. Componenti UI riutilizzabili**

---

## Panoramica

Il sistema di schermate si basa su un'architettura gerarchica in cui ogni schermata:

1. È identificata da un valore dell'enum `ESP3DScreenType` [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61)
2. Implementa una funzione `create()` all'interno di uno spazio dei nomi dedicato [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#25-115](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L25-L115)
3. Viene instradata tramite un dispatcher centralizzato `createScreen()` [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)
4. Estende `GenericScreen` per le funzionalità comuni come l'orientamento e lo stile [main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)
5. Si registra in `UIManager` per la gestione del ciclo di vita [main/display/screens/generic_screen.cpp#160-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L160-L165)

Architettura del livello di registrazione delle schermate

```mermaid
flowchart TD
    subgraph subGraph3 ["Integrazione di UIManager"]
        REGISTER["ui_manager.registerComponent()"]
        SCREEN_REG["Registro dei componenti di UIManager"]
        CLEANUP["Callback LV_EVENT_DELETE"]
    end
    subgraph subGraph2 ["Implementazione della schermata"]
        NAMESPACE["Namespace yourScreen"]
        CREATE_FUNC["Funzione yourScreen::create()"]
        GENERIC["Istanza di GenericScreen"]
        CONTAINER["lv_obj_t* container"]
        UI_ELEMENTS["Elementi dell'interfaccia (etichette, pulsanti, ecc.)"]
    end
    subgraph subGraph1 ["Dispatcher delle schermate"]
        CREATE["createScreen() (esp3d_screen_type.cpp:122-232)"]
        SWITCH["istruzioni case di switch(screen_type)"]
    end
    subgraph subGraph0 ["Livello di registrazione delle schermate"]
        ENUM["enum ESP3DScreenType (esp3d_screen_type.h:26-61)"]
        NAMES["array screen_type_names (esp3d_screen_type.h:81-103)"]
    end
    ENUM --> CREATE
    CREATE --> SWITCH
    SWITCH --> CREATE_FUNC
    CREATE_FUNC --> GENERIC
    GENERIC --> CONTAINER
    CONTAINER --> UI_ELEMENTS
    CREATE_FUNC --> REGISTER
    REGISTER --> SCREEN_REG
    CREATE_FUNC --> CLEANUP
```

Sources:[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-103](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L103)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)

---

## Sequenza di creazione della schermata

Il diagramma seguente mostra il flusso completo dalla richiesta di creazione della schermata fino alla schermata attiva, usando i nomi reali di funzioni e variabili del codebase:

Sequenza di inizializzazione della schermata

```mermaid
sequenceDiagram
    participant Caller
    participant createScreen as "createScreen(type)"
    participant Namespace as "yourScreen::create()"
    participant GenericScreen as "GenericScreen::GenericScreen()"
    participant UIManager as "ui_manager"
    participant LVGL as Libreria LVGL
    Caller->>createScreen: createScreen(ESP3DScreenType::your_screen)
    createScreen->>Namespace: Il case reindirizza a yourScreen::create()
    Note over Namespace: Definisci button_configs[]
    Namespace->>GenericScreen: new GenericScreen(parent | screen_type | configs | user_data)
    GenericScreen->>GenericScreen: Controlla transition_in_progress_
    GenericScreen->>UIManager: applyScreenBackgroundStyle(screen_)
    GenericScreen->>LVGL: lv_obj_create(parent)
    GenericScreen->>LVGL: lv_screen_load(screen_)
    GenericScreen->>GenericScreen: Crea VirtualButtonsComponent
    GenericScreen->>UIManager: registerComponent(host_screen | type | this)
    GenericScreen-->>Namespace: Restituisce il puntatore all'istanza
    Namespace->>GenericScreen: getContainer()
    GenericScreen-->>Namespace: Restituisce container_
    Note over Namespace: Crea elementi dell'interfaccia sul contenitore
    Namespace->>LVGL: lv_label_create(container)
    Note over Namespace: Sottoscrizione agli aggiornamenti dei valori
    Namespace->>Namespace: esp3dTftValues.subscribe(index | callback)
    Namespace->>LVGL: lv_obj_add_event_cb(screen | onScreenDestroy | LV_EVENT_DELETE)
```

Sources:[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)[main/display/screens/generic_screen.h#52-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L52-L54)

---

## Guida all'implementazione passo per passo

### 1. Aggiungere il tipo di schermata all'enumerazione

Aggiungi il tuo tipo di schermata all'enum `ESP3DScreenType` in [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61) Se `ESP3D_LOG` è abilitato, aggiungi anche il nome stringa all'array `screen_type_names` in [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#81-103](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L81-L103)

### 2. Aggiungere la dichiarazione anticipata e il case del dispatcher

In [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#25-115](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L25-L115) aggiungi una dichiarazione anticipata della funzione `create()` della tua schermata all'interno del suo namespace. Poi aggiungi un'istruzione case alla funzione `createScreen()` [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#125-231](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L125-L231)

### 3. Implementare la funzione create()

La funzione `create()` è il punto di ingresso per l'istanziazione della schermata. Di solito segue questo schema:

1. Controlla l'istanza esistente: evita la creazione duplicata usando un puntatore di istanza statico (ad es. `files_screen_obj_instance`) [main/display/cnc/fluidnc/screens/files_screen.cpp#105](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L105-L105)
2. Definisci la configurazione dei pulsanti: usa la struttura `virtual_button_conf_t` per definire i pulsanti virtuali inferiori.
3. Istanza di GenericScreen: gestisce la creazione di base della schermata LVGL, lo stile dello sfondo e la registrazione dei componenti [main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)
4. Ottieni il contenitore: accedi al contenitore ruotabile tramite `getContainer()`[main/display/screens/generic_screen.h#63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L63-L63) per posizionare gli elementi dell'interfaccia.
5. Crea gli elementi dell'interfaccia: usa le funzioni LVGL standard (`lv_label_create`, ecc.) sul contenitore.
6. Sottoscrivi ai valori: se la schermata ha bisogno di dati in tempo reale (come la posizione), sottoscriviti a `esp3dTftValues` usando callback in stile `onFileEntryUpdate` [main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150)
7. Configura la pulizia: aggiungi una callback `LV_EVENT_DELETE` all'oggetto schermata per gestire la distruzione. Usa le macro `ESP3D_TRANSITION_START` o `ESP3D_CLEANUP_TIMER_BODY` se usi lo schema di transizione standard [main/display/esp3d_screen_transition.h#73-130](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h#L73-L130)

Sources:[main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/esp3d_screen_transition.h#73-130](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h#L73-L130)[main/display/cnc/fluidnc/screens/files_screen.cpp#105](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L105-L105)

---

## Integrazione dei componenti

Le schermate spesso utilizzano componenti specializzati. Il costruttore di `GenericScreen` registra automaticamente se stesso come `ComponentType::generic_screen`[main/display/screens/generic_screen.cpp#160-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L160-L165)

| Componente | Classe / Tipo | Scopo |
| --- | --- | --- |
| Pulsanti virtuali | `VirtualButtonsComponent` | Gestisce i 3 pulsanti inferiori di navigazione/azione [main/display/screens/generic_screen.h#31](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L31-L31) |
| Menu a elenco | `ListMenuScreen` | Classe di base per gli elenchi scorrevoli, come la sfogliatura dei file [main/display/cnc/fluidnc/screens/files_screen.cpp#42](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L42-L42) |
| Indicatori di stato | `ConnectionStatusComponent` | Mostra lo stato della rete/della comunicazione [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#72](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L72-L72) |

### Configurazione dei pulsanti virtuali

I pulsanti vengono configurati durante l'inizializzazione di `GenericScreen` [main/display/screens/generic_screen.cpp#147-157](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L157)

- `configs`: un array di `virtual_button_conf_t`.
- `hardware_btn_id`: corrisponde ai pulsanti fisici (0, 1, 2).
- `updateButtonsStyles()`: aggiorna l'aspetto dei pulsanti quando cambiano i temi [main/display/screens/generic_screen.h#67-73](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L67-L73)

Sources:[main/display/screens/generic_screen.cpp#147-157](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L157)[main/display/screens/generic_screen.h#31-73](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L31-L73)

---

## Ciclo di vita e pulizia

Ogni schermata deve implementare un meccanismo di pulizia, tipicamente attivato da `LV_EVENT_DELETE`.

Processo di pulizia della schermata

```mermaid
flowchart TD
    EVENT["LV_EVENT_DELETE attivato"]
    UNSUB["Annulla la sottoscrizione a esp3dTftValues"]
    UNREG["ui_manager.unregisterComponent()"]
    PREP["screen_instance->prepareForDestruction()"]
    DEL["delete screen_instance"]
    RESET["Imposta i puntatori statici a nullptr"]
    EVENT --> UNSUB
    UNSUB --> PREP
    PREP --> UNREG
    UNREG --> DEL
    DEL --> RESET
```

Il metodo `prepareForDestruction()` in `GenericScreen` si occupa di deregistrare il componente dall'`UIManager` e di pulire i pulsanti virtuali [main/display/screens/generic_screen.cpp#252-272](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L252-L272) Schermate specifiche come `files_screen` estendono questo comportamento per fermare i timer (ad es. `watchdog_timer`) e svuotare i buffer [main/display/cnc/fluidnc/screens/files_screen.cpp#139-142](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L142)

Sources:[main/display/screens/generic_screen.cpp#252-272](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L252-L272)[main/display/screens/generic_screen.h#58](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L58-L58)[main/display/cnc/fluidnc/screens/files_screen.cpp#139-142](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L142)

---

## Integrazione delle traduzioni

Il testo non deve mai essere scritto direttamente nel codice. Usa `ESP3DTranslationService` e l'enum `ESP3DLabel`.

1. Definisci l'etichetta: aggiungi una definizione di etichetta nei file di definizione `.inc` (ad es. `esp3d_translations_defs.inc`).
2. Genera l'enum: la macro `ESP3D_TR_DEF` genera il valore dell'enum in `ESP3DLabel`[main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)
3. Implementa il fallback: assicurati che la stringa venga aggiunta alla tabella di fallback in inglese `kEnglishTexts`[main/display/esp3d_translations_init.cpp#33-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L33-L37)
4. Recupera il testo: nella schermata, recupera il testo usando `esp3d_translations_english(ESP3DLabel::label_name)`[main/display/esp3d_translations_init.cpp#45-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L45-L51)

Sources:[main/display/esp3d_translations_init.cpp#33-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L33-L51)[main/display/esp3d_translations_list.h#32-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L32-L47)[tools/language_packs/template.lng#11-47](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L47)
