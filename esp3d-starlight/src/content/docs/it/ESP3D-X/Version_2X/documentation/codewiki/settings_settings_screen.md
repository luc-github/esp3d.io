---
title: "settings_settings_screen"
---

# settings_settings_screen

## Introduzione

`settings_settings_screen` è la **schermata di configurazione di primo livello della pulsantiera**. Presenta un
menu circolare (radiale) in cui ogni sezione a fetta corrisponde a un aspetto configurabile della
pulsantiera — dalle scelte estetiche (tema, lingua, retroilluminazione) al cablaggio di trasporto (velocità
seriale in baud rate, scansione dei dispositivi Bluetooth, scansione del server WiFi) e alle azioni distruttive (ripristino di fabbrica,
riavvio di fabbrica).

**File sorgente:** `main/display/cnc/screens/settings_screen.cpp`

La schermata è basata su [`CircularMenuScreen`](screen_base_infrastructure.md) e
eredita quindi la navigazione radiale standard, la chiusura a due fasi e l'infrastruttura encoder/trascinamento touch.
Contiene anche due componenti in overlay — `ConnectionStatusComponent` e
`FirmwareStatusComponent` — in linea con le altre schermate di lavoro CNC.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph cnc_shared["cnc_shared (UI_Framework_&_Screens)"]
        SS["settingsScreen::create()\nmain/display/cnc/screens/settings_screen.cpp"]
        CMS["CircularMenuScreen\n(classe base)"]
        GS["GenericScreen\n(classe base)"]
        CSC["ConnectionStatusComponent"]
        FSC["FirmwareStatusComponent"]
    end

    subgraph child_screens["Schermate figlie"]
        LANG["languages_screen"]
        SLS["settings_list_screen"]
        BR["baudrate_screen"]
        WS["wifi_scan_screen"]
        BT["scan_bt_screen"]
        SRV["server_scan_screen"]
        OPS["output_selection_screen"]
        MB["message_box_screen"]
    end

    subgraph parent["Schermata genitore"]
        MAIN["main_screen"]
    end

    subgraph settings_nvm["Archiviazione persistente"]
        NVS["ESP3DSettings (NVS)\nesp3d_output_client\nesp3d_brightness_level\nesp3d_hide_lock\nesp3d_orientation\nesp3d_theme"]
    end

    MAIN -->|"naviga verso"| SS
    SS --> CMS --> GS
    SS -->|"si sovrappone a"| CSC
    SS -->|"si sovrappone a"| FSC
    SS -->|"Sezione lingua"| LANG
    SS -->|"Sezione editor delle impostazioni"| SLS
    SS -->|"Configurazione output seriale/uart"| BR
    SS -->|"Configurazione output wifi/ws"| WS
    SS -->|"Configurazione output BT"| BT
    SS -->|"Sezione Scansione server"| SRV
    SS -->|"Sezione Selezione output"| OPS
    SS -->|"conferma"| MB
    SS -->|"lettura/scrittura"| NVS
```

---

## Mappa delle sezioni

Il menu circolare è composto da sezioni che vengono incluse o escluse al **momento della compilazione** tramite
flag del preprocessore. Alle sezioni vengono assegnati ID sequenziali (l'enum `SettingsSections`) a partire
da 0; il numero totale è `ESP3D_TOTAL_SECTIONS`.

| Enum sezione | ID predefinito | Guardia di compilazione | Chiave etichetta | Comportamento |
|---|---|---|---|---|
| `ESP3D_SECTION_LOCK_UI` | 0 | sempre | `show_lock_ui` / `hide_lock_ui` | Alterna la visibilità del blocco dell'interfaccia (persistito in NVS, icona aggiornata sul posto) |
| `ESP3D_SECTION_SOUND` | 1 | `ESP3D_BUZZER_FEATURE` | `enable_sound` / `disable_sound` | Attiva/disattiva il suono (persistito, `esp3d_sound.enable()`, vedi [buzzer.md](buzzer.md)) |
| `ESP3D_SECTION_ROTATION` | 2 | `ESP3D_DYNAMIC_ROTATION_FEATURE` | `orientation` | Entra nella modalità di modifica della rotazione; l'encoder cicla 0→90→180→270 gradi |
| `ESP3D_SECTION_BACKLIGHT` | 3 | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | `"N%"` grezza | Entra nella modalità di modifica della retroilluminazione; l'encoder varia a passi di ±5% (0–100%) |
| `ESP3D_SECTION_LANGUAGE` | +0 | sempre | `ui_language` | Vai a `languages_screen` |
| `ESP3D_SECTION_THEME` | +1 | sempre | `theme` + nome del tema | Entra nella modalità di modifica per la selezione del tema; anteprima in tempo reale a ogni passo dell'encoder |
| `ESP3D_SECTION_RESET_SETTINGS` | +2 | sempre | `reset_settings` | Dialogo di conferma, poi `esp3dXsettings.reset()` + `esp_restart()` |
| `ESP3D_SECTION_FACTORY_REBOOT` | +3 | `ESP3D_FACTORY_FEATURE && ESP3D_SHOW_MENU_FACTORY` | `factory_reboot` | Dialogo di conferma, poi `esp3dCommands.rebootToFactory()` + `esp_restart()` |
| `ESP3D_SECTION_SETTINGS_EDITOR` | +n | sempre | `settings_editor` | Vai a `settings_list_screen` |
| `ESP3D_SECTION_OUTPUT_SELECTION` | +n+1 | `ESP3D_BT_SERIAL_FEATURE or ESP3D_BT_BLE_FEATURE or ESP3D_WIFI_FEATURE or ESP3D_UART_EXT_FEATURE` | dinamica | Vai a `output_selection_screen` |
| `ESP3D_SECTION_OUTPUT_CONFIGURATION` | +n+2 | sempre | dinamica in base al tipo di client | Vai a `baudrate_screen`, `wifi_scan_screen` o `scan_bt_screen` a seconda del client di output **in esecuzione** |
| `ESP3D_SECTION_SERVER_SCAN` | +n+3 | `ESP3D_IP_CNC_CLIENT_FEATURE` | `server_scan` | Vai a `server_scan_screen`; nascosta a meno che `socket_client` o `websocket_client` non sia l'output attivo |

### Instradamento dinamico della configurazione di output

La destinazione di navigazione della sezione `ESP3D_SECTION_OUTPUT_CONFIGURATION` viene risolta a runtime in base al
client di output **in esecuzione** (`esp3dCommands.getOutputClient()`), così come la sezione mostrata in
`create()` (a14). Il valore NVS (`esp3d_output_client`) è la modalità per il prossimo avvio: dopo
"seleziona WiFi + rifiuta il riavvio" il dispositivo è ancora su seriale, e mostrare WiFi (pulsanti di scansione…)
offriva azioni che avrebbero potuto solo fallire con "modalità non valida" finché non avveniva il riavvio. Vedi
[settings_selection_screens.md](settings_selection_screens.md) per la schermata di selezione dell'output.

| `ESP3DClientType` | Schermata di destinazione |
|---|---|
| `serial` | `baudrate_screen` |
| `uart_ext` (se `ESP3D_UART_EXT_FEATURE`) | `baudrate_screen` |
| `socket_client` (se `ESP3D_IP_CNC_CLIENT_FEATURE`) | `wifi_scan_screen` |
| `websocket_client` (se `ESP3D_WS_CLIENT_SERVICE_FEATURE`) | `wifi_scan_screen` |
| `bt_serial` / `bt_ble` (se `ESP3D_BT_*_FEATURE`) | `scan_bt_screen` |

---

## Modalità dell'encoder

L'encoder può essere **riutilizzato**, passando dalla navigazione del menu alla modifica dei valori, per tre sezioni.
La modalità attiva viene tracciata all'interno di `CircularMenuComponent::encoderEnabledFor()` e interrogata da
`onEncoderEvent`.

| Costante di modalità | Valore | Attiva quando | Effetto della direzione dell'encoder |
|---|---|---|---|
| `ESP3D_MENU_SELECTION` | base | predefinito | Vai alla sezione adiacente |
| `ESP3D_ENCODER_ROTATION` | `ESP3D_MENU_SELECTION + 1` | Sezione rotazione attivata | Cicla l'orientamento 0/900/1800/2700 (decimi di grado), con ritorno all'inizio |
| `ESP3D_ENCODER_BACKLIGHT` | `ESP3D_MENU_SELECTION + 2` | Sezione retroilluminazione attivata | Regola la luminosità ±5% (limitata 0–100%) |
| `ESP3D_ENCODER_THEME` | `ESP3D_MENU_SELECTION + 3` | Sezione tema attivata | Passa al tema successivo/precedente con anteprima in tempo reale |

La sezione **entra nella modalità di modifica** al primo tocco e **esce/salva al secondo tocco**; il tasto Indietro
annulla e ripristina il valore precedentemente memorizzato nella cache. I colori dell'arco e dell'icona della sezione
passano a `ESP3D_ACCENT_ACTIVE_COLOR` mentre è attiva, per fornire un riscontro visivo.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> SelectionMode : create()
    SelectionMode --> RotationEdit : tocca la sezione Rotation (1ª)
    SelectionMode --> BacklightEdit : tocca la sezione Backlight (1ª)
    SelectionMode --> ThemeEdit : tocca la sezione Theme (1ª)
    RotationEdit --> SelectionMode : tocca la sezione Rotation (2ª) - applica
    RotationEdit --> SelectionMode : premi Indietro - annulla e ripristina cached_orientation_
    BacklightEdit --> SelectionMode : tocca la sezione Backlight (2ª) - salva in NVS
    BacklightEdit --> SelectionMode : premi Indietro - annulla e ripristina cached_backlight_level_
    ThemeEdit --> SelectionMode : tocca la sezione Theme (2ª) - salva in NVS
    ThemeEdit --> SelectionMode : premi Indietro - annulla e ripristina cached_theme_
```

---

## Pulsanti virtuali

Alla fine della schermata sono definiti tre pulsanti virtuali:

| Slot pulsante | Icona (modalità di selezione) | Icona (modalità di modifica, solo touch) | Comportamento alla pressione | Comportamento al rilascio |
|---|---|---|---|---|
| Pulsante 0 (OK) | icona di conferma | icona di conferma | `simulate_click(current_section)` sul menu circolare | `releaseSection(current_section)` |
| Pulsante 1 (rotazione in senso orario) | nascosta | `arrow_up_b` | Emette il passo encoder `+1` tramite `emitEncoderStep(1)` | Nessuna azione |
| Pulsante 2 (Indietro / rotazione in senso antiorario) | `back_b` | `arrow_down_b` | Modalità di selezione: beep. Modifica con encoder hardware: nessuna operazione. Modifica solo touch: emette il passo encoder `-1` | Modalità di selezione: naviga a `main_screen`. Modifica con encoder hardware: annulla e ripristina il valore memorizzato nella cache |

`ShowEncoderControls(bool state)` viene chiamata dopo ogni pressione/rilascio di una sezione per mostrare/nascondere
il pulsante 1 e alternare l'icona del pulsante 2 tra `back_b` e `arrow_down_b`, mantenendo la barra dei pulsanti
coerente con la modalità encoder corrente. Questa funzione non esegue alcuna operazione nelle build con encoder hardware
(`ESP3D_HARDWARE_ENCODER_FEATURE`).

---

## Riferimento delle funzioni

### `create()`

Punto di ingresso chiamato dal router delle schermate quando viene richiesto `ESP3DScreenType::settings`.

1. Azzera tutti i flag statici di guardia alle transizioni tramite `ESP3D_TRANSITION_RESET`.
2. Genera `std::runtime_error` se esiste già un'istanza (indica un bug nella gestione delle schermate).
3. Costruisce l'array statico `settings_menu_sections[]` (filtrato in fase di compilazione in base ai feature flag).
4. Crea un `CircularMenuScreen` con `std::nothrow`; lo valida con `isValid()`.
5. Pre-inizializza il testo della sezione del tema prima che `showMenu()` lo renderizzi (evita il lampeggio di una
   semplice etichetta "Theme" al primo avvio, mentre l'array statico delle sezioni è ancora `Translatable`).
6. Chiama `showMenu()` per renderizzare il menu radiale.
7. Registra la schermata in `UIManager` e associa la callback `LV_EVENT_DELETE`
   (`onScreenDestroy`) all'oggetto LVGL principale per una pulizia automatica sicura.
8. Chiama `onScreenCreated()` per applicare a ogni sezione lo stato iniziale noto a runtime.
9. Nelle build solo touch, nasconde inizialmente il pulsante 1 (mostrato solo durante la modifica del valore).
10. Crea le overlay `ConnectionStatusComponent` e `FirmwareStatusComponent` con
    `std::nothrow`; se l'allocazione fallisce, registra il messaggio e salta l'operazione senza errori.

### `onScreenDestroy(lv_event_t *e)`

Callback `LV_EVENT_DELETE` di LVGL registrata sull'oggetto principale della schermata.

- Se `prepareForDestruction()` non è già stata chiamata (percorso di emergenza), la chiama ora.
- Elimina `firmware_status_component` e `connection_status_component`.
- Chiama `ui_manager.unregisterScreen(ESP3DScreenType::settings)`.
- Elimina `settings_screen_obj_instance` e imposta a null tutti i puntatori statici.

### `onMenuSectionPress(int32_t section_id)`

Chiamata da `CircularMenuComponent` a ogni evento di pressione di una sezione.

- Protegge da stati di schermata non validi e da blocchi di transizione (`isActionAllowed`).
- Riproduce `ESP3D_SELECTION_BEEP`.

### `onMenuSectionRelease(int32_t section_id, uint32_t duration_ms)`

Il dispatcher principale delle azioni. Gestisce tutta la logica specifica della sezione al rilascio.

| Sezione | Azione eseguita |
|---|---|
| `LOCK_UI` | Alterna `ui_manager.getHideLock()` e aggiorna icona ed etichetta della sezione direttamente |
| `SOUND` | Alterna `esp3d_sound.enable(!esp3d_sound.enabled(), true)` (salvato nelle impostazioni) e aggiorna icona ed etichetta della sezione direttamente |
| `ROTATION` | Alterna la modalità `ESP3D_ENCODER_ROTATION`; all'uscita applica l'orientamento in sospeso tramite `ui_manager.setOrientationFromAngle()` |
| `BACKLIGHT` | Alterna la modalità `ESP3D_ENCODER_BACKLIGHT`; all'uscita scrive `esp3d_brightness_level` in NVS se è cambiato |
| `LANGUAGE` | `navigateTo(ESP3DScreenType::languages)` |
| `THEME` | Alterna la modalità `ESP3D_ENCODER_THEME`; all'uscita chiama `ui_manager.setTheme()` se è cambiato. Con l'anteprima live e quando un tema viene applicato, anche i componenti di stato della connessione e di stato del firmware ricevono `updateThemeColor()` (a14), come fanno i pulsanti virtuali e il menu circolare |
| `RESET_SETTINGS` | Apre la schermata di conferma `message_box_screen`; alla conferma: `esp3dXsettings.reset()`, poi casella di informazioni, poi timer di 2 s, poi `esp_restart()` |
| `FACTORY_REBOOT` | Apre la schermata di conferma `message_box_screen`; alla conferma: `esp3dCommands.rebootToFactory()`, poi casella di informazioni, poi timer di 2 s, poi `esp_restart()` |
| `SETTINGS_EDITOR` | `navigateTo(ESP3DScreenType::settings_list)` |
| `OUTPUT_SELECTION` | `navigateTo(ESP3DScreenType::output_selection)` |
| `OUTPUT_CONFIGURATION` | Usa il client di output in esecuzione (`getOutputClient()`); instrada verso `baudrate`, `wifi_scan` o `scan_bt` |
| `SERVER_SCAN` | `navigateTo(ESP3DScreenType::server_scan)` |

Dopo ogni rilascio, `ShowEncoderControls` viene chiamata per sincronizzare la visibilità dei pulsanti con la nuova
modalità encoder.

### `onEncoderEvent(int32_t direction, int32_t step, int32_t total_steps)`

Distribuisce i passi encoder in base alla modalità encoder corrente:

- **`ESP3D_ENCODER_ROTATION`**: aumenta o diminuisce `pending_orientation_` di 900
  (decimi di grado), con riavvolgimento al confine [0, 2700]. Chiama `setCenterTextRotation` per
  l'anteprima in tempo reale.
- **`ESP3D_ENCODER_BACKLIGHT`**: regola `pending_backlight_level_` di `direction * 5`, con limite
  a [0, 100]. Chiama `backlight_set()` e aggiorna l'etichetta del testo grezzo della sezione.
- **`ESP3D_ENCODER_THEME`**: chiama `ui_manager.nextTheme(false)` o `previousTheme(false)`,
  aggiorna il testo della sezione del tema e forza il ridisegno dei pulsanti virtuali e del menu
  circolare per un'anteprima in tempo reale completa tramite `lv_obj_invalidate`.
- **`ESP3D_MENU_SELECTION`** (predefinito): nessuna azione qui; la classe base gestisce
  automaticamente la navigazione tra le sezioni.

### `onBackButtonPress(int32_t button_idx, void *user_data)`

- **Modalità di selezione**: riproduce `ESP3D_BACK_BEEP`.
- **Modalità di modifica, encoder HW**: non riproduce alcun beep; l'azione di annullamento viene
  eseguita al rilascio.
- **Modalità di modifica, solo touch**: emette un passo encoder di `-1` tramite
  `VirtualButtonsComponent::emitEncoderStep(-1)` (il pulsante 2 funge anche da rotazione in senso
  antiorario).

### `onBackButtonRelease(int32_t button_idx, uint32_t duration_ms, void *user_data)`

- **Solo touch, modalità di modifica**: nessuna operazione al rilascio (l'azione è già stata
  eseguita alla pressione).
- **Encoder HW, modalità di modifica**: reimposta l'encoder su `ESP3D_MENU_SELECTION` e ripristina
  i valori memorizzati nella cache:
  - **Rotazione**: ripristina `cached_orientation_` tramite `updateOrientation` +
    `setCenterTextRotation`.
  - **Retroilluminazione**: ripristina `cached_backlight_level_` tramite `backlight_set()` e
    aggiorna l'etichetta.
  - **Tema**: ripristina `cached_theme_` tramite `ui_manager.setTheme(cached_theme_, false)` e
    forza l'aggiornamento del colore del tema sui pulsanti virtuali e sul menu circolare.
- **Modalità di selezione**: chiama `navigateTo(RETURN_SCREEN)` (`ESP3DScreenType::main`).

### `onOKButtonPress(int32_t button_idx, void *user_data)`

Simula la pressione di una sezione su `get_current_section()` tramite
`CircularMenuComponent::simulate_click`.

### `onOKButtonRelease(int32_t button_idx, uint32_t duration_ms, void *user_data)`

Rilascia la pressione simulata della sezione tramite `CircularMenuComponent::releaseSection`.

### `onRotatePress(int32_t button_idx, void *user_data)`

Solo per build solo touch (`!ESP3D_HARDWARE_ENCODER_FEATURE`).

Emette un passo encoder di `+1` tramite `VirtualButtonsComponent::emitEncoderStep(1)`. Il pulsante
1 funge da sostituto dell'encoder in senso orario quando si è in modalità di modifica del valore.

### `cleanup_timer_cb(lv_timer_t *timer)`

Prima fase del teardown in due fasi. Chiama `prepareForDestruction()` sulla schermata e su tutti i
componenti di overlay, avvia l'animazione di caricamento LVGL verso la schermata di destinazione,
poi attiva `transition_timer_cb` con `ESP3D_TRANSITION_SCREEN_DELAY_MS`.

### `transition_timer_cb(lv_timer_t *timer)`

Seconda fase del teardown. Si esegue al termine dell'animazione LVGL. Chiama
`createScreen(next_screen_target)` per istanziare la schermata di destinazione e azzera
`transition_in_progress_`.

---

## Ciclo di vita e teardown

```mermaid
sequenceDiagram
    participant User
    participant SS as settingsScreen
    participant UIManager
    participant LVGL

    User->>SS: tocca il pulsante Indietro (modalità di selezione)
    SS->>SS: navigateTo(main)
    SS->>SS: prepareForDestruction() - guard impostata sulla schermata e sugli overlay
    SS->>LVGL: lv_timer_create(cleanup_timer_cb, 1 tick)

    LVGL->>SS: cleanup_timer_cb viene attivato
    SS->>LVGL: lv_screen_load_anim(main_screen, ...)
    SS->>LVGL: lv_timer_create(transition_timer_cb, delay)

    LVGL->>SS: transition_timer_cb viene attivato
    SS->>UIManager: createScreen(main)

    LVGL->>SS: LV_EVENT_DELETE sull'oggetto schermata precedente
    SS->>SS: onScreenDestroy() - elimina gli overlay, disregistra, elimina l'istanza
```

Il flag `is_prepared_for_destruction_` è un latch a senso unico. Una volta impostato, tutte le callback di pressione delle sezioni, dell'encoder e dei pulsanti terminano in anticipo senza toccare gli oggetti LVGL. Il flag `cleanup_executed_` impedisce che `prepareForDestruction()` venga eseguito due volte quando arrivano sia una navigazione esplicita sia l'evento delete di LVGL.

---

## Flusso dei dati: modalità di modifica valore (esempio backlight)

```mermaid
sequenceDiagram
    participant User
    participant SS as settingsScreen
    participant CM as CircularMenuComponent
    participant HW as backlight_set()
    participant NVS as esp3dXsettings

    User->>SS: tocca la sezione Retroilluminazione (1° tocco, entra in modalità di modifica)
    SS->>CM: enableEncoderFor(ESP3D_ENCODER_BACKLIGHT)
    SS->>CM: update_section_color(ESP3D_ACCENT_ACTIVE_COLOR)
    SS->>SS: cache e valore pending impostati sul livello corrente

    User->>SS: ruota l'encoder in senso orario
    SS->>SS: pending_backlight_level_ += 5
    SS->>HW: backlight_set(pending_)
    SS->>CM: updateSectionRawText("75%")

    User->>SS: tocca la sezione Retroilluminazione (2° tocco - conferma)
    SS->>CM: enableEncoderFor(ESP3D_MENU_SELECTION)
    SS->>CM: update_section_color(ESP3D_MENU_ICON_COLOR)
    SS->>NVS: writeByte(esp3d_brightness_level, pending_)

    alt L'utente preme Indietro invece di confermare
        User->>SS: Rilascio del pulsante Indietro (encoder HW)
        SS->>HW: backlight_set(cached_backlight_level_)
        SS->>CM: updateSectionRawText("50%")
        SS->>CM: enableEncoderFor(ESP3D_MENU_SELECTION)
    end
```

---

## Flusso di conferma di reset / riavvio di fabbrica

Entrambe le azioni distruttive utilizzano uno schema a due passaggi con una casella di messaggio per evitare esecuzioni accidentali:

```mermaid
flowchart TD
    A["L'utente tocca Reimposta impostazioni\no Riavvio di fabbrica"] --> B["messageBoxScreen::show_confirmation()"]
    B --> C{Scelta dell'utente}
    C -- "Annulla" --> D["Ritorna a settings_screen\nnessuna variazione di stato"]
    C -- "Conferma" --> E["Esegue l'azione\nreset() o rebootToFactory()"]
    E --> F["Timer 200 ms\nla finestra di conferma si chiude"]
    F --> G["messageBoxScreen::show_information()\nLa scheda verrà riavviata..."]
    G --> H["Timer 2000 ms\nl'utente legge il messaggio"]
    H --> I["esp_restart()"]
```

`prepareForDestruction` viene passato a `show_confirmation` in modo che la schermata delle impostazioni venga chiusa in sicurezza prima che la casella di messaggio venga renderizzata sopra di essa.

---

## Stato iniziale delle sezioni (`onScreenCreated`)

Dopo che il menu radiale è stato renderizzato, `onScreenCreated()` applica le sovrascritture note a runtime che non possono essere codificate nell'array statico `settings_menu_sections[]`:

| Sezione | Inizializzazione |
|---|---|
| `LOCK_UI` | Icona ed etichetta impostate in base a `ui_manager.getHideLock()` |
| `SOUND` | Icona ed etichetta impostate in base a `esp3d_sound.enabled()` |
| `BACKLIGHT` | Etichetta di testo grezza impostata a `"N%"` da `backlight_get_current()` |
| `THEME` | Colore dell'arco impostato a `ESP3D_ACCENT_SELECT_COLOR`; etichetta aggiornata con il nome del tema corrente tramite `getCurrentThemeName()` |
| `OUTPUT_SELECTION` | Icona ed etichetta impostate in base a `esp3d_output_client` corrente |
| `OUTPUT_CONFIGURATION` | Icona ed etichetta impostate in base a `esp3d_output_client` corrente |
| `SERVER_SCAN` | Nascosta (`UIItemType::Hidden`) per tutti i client tranne `socket_client` / `websocket_client` |

---

## Componenti overlay

Entrambi i componenti overlay vengono creati con `std::nothrow`. Se l'allocazione fallisce, la schermata resta completamente funzionante ma senza quell'indicatore overlay.

### `ConnectionStatusComponent`

Mostra lo stato di connessione in tempo reale (trasporto + server) come una piccola icona nell'angolo superiore. Toccandola si naviga verso `connection_status_screen` con `return_screen = ESP3DScreenType::settings`. Vedi [`grbl_module_connection_status.md`](grbl_module_connection_status.md) per il riferimento dettagliato dell'interfaccia; la schermata delle impostazioni usa lo stesso componente delle altre schermate CNC.

### `FirmwareStatusComponent`

Mostra l'icona dello stato del firmware in tempo reale. Toccandola si naviga verso `firmware_status_screen` e si torna a `settings_screen` premendo Indietro.

Entrambi gli overlay passano `prepareForDestruction` come loro hook `prepare_parent_screen_destruction`, così che navigando via dalla schermata delle impostazioni con un tocco su un overlay la schermata delle impostazioni venga chiusa correttamente prima che si apra la schermata di destinazione dell'overlay.

---

## Variabili di stato statiche

| Variabile | Tipo | Scopo |
|---|---|---|
| `settings_screen_obj_instance` | `CircularMenuScreen *` | Puntatore dell'unica istanza; null tra le navigazioni |
| `connection_status_component` | `ConnectionStatusComponent *` | Istanza dell'overlay di connessione |
| `firmware_status_component` | `FirmwareStatusComponent *` | Istanza dell'overlay del firmware |
| `transition_timer` | `lv_timer_t *` | Handle del timer di chiusura di seconda fase |
| `cleanup_timer` | `lv_timer_t *` | Handle del timer di chiusura di prima fase |
| `is_prepared_for_destruction_` | `bool` | Latch a senso unico impostato da `prepareForDestruction()` |
| `cleanup_executed_` | `bool` | Impedisce la doppia esecuzione della pulizia |
| `next_screen_target` | `ESP3DScreenType` | Schermata di destinazione memorizzata prima dell'avvio della transizione |
| `cached_orientation_` | `int32_t` | Orientamento al momento dell'ingresso nella modalità di modifica della rotazione |
| `pending_orientation_` | `int32_t` | Valore di orientamento di lavoro durante la modifica della rotazione |
| `cached_backlight_level_` | `int` | Luminosità al momento dell'ingresso nella modalità di modifica del backlight |
| `pending_backlight_level_` | `int` | Valore di luminosità di lavoro durante la modifica del backlight |
| `cached_theme_` | `Theme` | Tema al momento dell'ingresso nella modalità di modifica del tema |

---

## Gerarchia degli oggetti LVGL

```mermaid
graph TD
    SCR["lv_screen radice\nregistrato con UIManager\nLV_EVENT_DELETE attiva onScreenDestroy"]
    CON["container_\nfiglio ruotabile a schermo intero"]
    CIR["CircularMenuComponent\nsezioni radiali e disco centrale"]
    VBT["VirtualButtonsComponent\nstriscia di 3 pulsanti in basso"]
    CSC["ConnectionStatusComponent\noverlay in alto a destra"]
    FSC["FirmwareStatusComponent\noverlay in alto a sinistra"]

    SCR --> CON
    CON --> CIR
    CON --> VBT
    CON --> CSC
    CON --> FSC
```

---

## Mappa di navigazione

```mermaid
flowchart LR
    MAIN["main_screen"] -->|"sezione impostazioni"| SS["settings_screen"]
    SS -->|"sezione lingua"| LANG["languages_screen"]
    SS -->|"sezione Editor delle impostazioni"| SLS["settings_list_screen"]
    SS -->|"sezione Output Config seriale o uart_ext"| BR["baudrate_screen"]
    SS -->|"sezione Output Config socket o websocket"| WS["wifi_scan_screen"]
    SS -->|"sezione Output Config bt_serial o bt_ble"| BT["scan_bt_screen"]
    SS -->|"Sezione Server Scan"| SRV["server_scan_screen"]
    SS -->|"Sezione Selezione output"| OPS["output_selection_screen"]
    SS -->|"Conferma Reset o reset di fabbrica"| MB["message_box_screen"]
    SS -->|"Pulsante Indietro"| MAIN
    SS -->|"Tocca su ConnectionStatus"| CSS["connection_status_screen"]
    SS -->|"Tocca su FirmwareStatus"| FS["firmware_status_screen"]
```

---

## Dipendenze

| Dipendenza | Ruolo |
|---|---|
| [`CircularMenuScreen`](screen_base_infrastructure.md) | Classe base — menu radiale, orientamento, pulsanti virtuali, chiusura in due fasi |
| [`ConnectionStatusComponent`](grbl_module_connection_status.md) | Overlay dello stato di connessione in tempo reale; stesso componente delle schermate jog/stato/sonda |
| `FirmwareStatusComponent` (`cnc/components/firmware_status.h`) | Overlay dello stato del firmware in tempo reale |
| [`messageBoxScreen`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Finestre di conferma e di informazioni per Reset Settings e Factory Reboot |
| `UIManager` (`esp3d_ui.h`) | Gestione dei temi (`getTheme`, `setTheme`, `nextTheme`, `previousTheme`, `getCurrentThemeName`), orientamento (`setOrientationFromAngle`, `getOrientationAngle`), stato del blocco nascondi |
| `ESP3DSettings` / `esp3dXsettings` | Lettura/scrittura NVS per `esp3d_output_client`, `esp3d_brightness_level` |
| `esp3d_sound` | Attivazione/disattivazione del suono e verifica dello stato abilitato |
| `backlight_set` / `backlight_get_current` | Controllo hardware della retroilluminazione (richiede `ESP3D_BRIGHTNESS_CONTROL_FEATURE`) |
| `esp3dCommands.rebootToFactory()` | Cambio di partizione OTA per il riavvio di fabbrica (richiede `ESP3D_FACTORY_FEATURE`) |
| `ESP3DTranslationService` | Traduzione delle etichette a runtime per il testo dei messaggi di conferma e di informazione |
| LVGL | Tutto il rendering, i timer e la consegna degli eventi |

---

## Documentazione correlata

- [`screen_base_infrastructure.md`](screen_base_infrastructure.md) — `GenericScreen`, `CircularMenuScreen`, pattern di chiusura in due fasi
- [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — mappa completa delle connessioni tra schermate e matrice hardware
- [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — dettagli del protocollo di transizione basato su timer
- [`settings_settings_list_screen.md`](settings_settings_list_screen.md) — schermata secondaria per le impostazioni avanzate della pulsantiera (passi jog/feedrate, parametri di rete, polling, ecc.)
- [`grbl_module_connection_status.md`](grbl_module_connection_status.md) — riferimento dell'API `ConnectionStatusComponent`
- [`ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — riferimento dei token del tema (`ESP3D_ACCENT_ACTIVE_COLOR`, `ESP3D_ACCENT_SELECT_COLOR`, ecc.)
- [`theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — definizioni dei token di colore semantici per il sistema dei temi
