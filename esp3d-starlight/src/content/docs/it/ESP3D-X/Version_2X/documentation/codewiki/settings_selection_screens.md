---
title: "Schermate di selezione delle impostazioni"
---

# Schermate di selezione delle impostazioni

## Panoramica

Il modulo **Schermate di selezione delle impostazioni** è una raccolta di cinque schermate di selezione da elenco a scopo singolo che permettono all'utente di scegliere un valore da un insieme predefinito di opzioni e di salvarlo nella NVS (Non-Volatile Storage). Ogni schermata è costruita sopra [`ListMenuScreen`](UI_Framework_and_Screens.md) e segue un pattern di ciclo di vita rigorosamente uniforme, il che le rende coerenti, sicure per la memoria e sicure da distruggere dalle callback di eventi LVGL.

Le cinque schermate sono:

| Schermata | Namespace | Impostazione modificata |
|---|---|---|
| Velocità seriale | `baudrateScreen` | `esp3d_baud_rate` |
| Intervallo di polling | `pollingScreen` | `esp3d_polling_interval` (tramite gestore GCode) |
| Timeout dello schermo | `screenTimeoutScreen` | `esp3d_screen_timeout` |
| Client di output | `outputSelectionScreen` | `esp3d_output_client` / `esp3d_radio_mode` |
| Lingua | `languagesScreen` | pacchetto di traduzione attivo |

---

## Architettura

### Posizione nella gerarchia dell'interfaccia UI

Le schermate di selezione delle impostazioni sono nodi foglia raggiunti dal flusso di navigazione delle impostazioni:

```
main_screen
  └── settings_screen (circular menu)
        ├── baudrate_screen          ← this module
        ├── output_selection_screen  ← this module
        ├── languages_screen         ← this module
        └── settings_list_screen
              ├── polling_screen              ← this module
              └── screen_timeout_screen (*)   ← this module
                  (* requires ESP3D_BRIGHTNESS_CONTROL_FEATURE)
```

Nessuna schermata di questo modulo apre altre schermate secondarie, tranne `output_selection_screen`, che può aprire una finestra di conferma `message_box_screen` prima di riavviare.

### Dipendenze tra i componenti

| Dipendenza | Usata da |
|---|---|
| `ListMenuScreen` | tutte e cinque le schermate (classe base) |
| `UIManager` (`esp3d_ui.h`) | tutte e cinque le schermate |
| `ESP3DSettings` | baudrate, polling, screen\_timeout, output\_selection |
| `ESP3DTranslationService` | tutte e cinque le schermate (etichette ed elenco delle lingue) |
| `esp3d_resources` (icone) | tutte e cinque le schermate (`back_b`, `ok_b`, `refresh_b`) |
| `message_box_screen` | output\_selection (conferma di riavvio) |
| `ActivityMonitoring` | screen\_timeout (aggiornamento in tempo reale del timeout) |
| `ESP3DGCodeHandlerService` | polling (aggiornamento in tempo reale dell'intervallo) |
| `ESP3DSerialClient` / `ESP3DUartExtClient` | baudrate (cambio in tempo reale del baud rate) |
| `ESP3DNetwork` | output\_selection (cambio della modalità radio) |

---

## Ciclo di vita comune delle schermate

Tutte e cinque le schermate implementano la stessa macchina a stati applicata tramite macro condivise
(`ESP3D_TRANSITION_START`, `ESP3D_TRANSITION_RESET`, `ESP3D_CLEANUP_TIMER_BODY`,
`ESP3D_PREPARE_DESTRUCTION_GUARD`, `ESP3D_TRANSITION_TIMER_BODY`).

```
create()
  ├── reset transition state  (ESP3D_TRANSITION_RESET)
  ├── build item list
  ├── new ListMenuScreen(...)  [std::nothrow + try/catch]
  ├── ui_manager.registerScreen(type, screen, prepareForDestruction)
  ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
  └── move_to_index(initial_selection)

─── user presses Back ───────────────────────────────────────────
  └── onBackButtonRelease()
        └── ESP3D_TRANSITION_START → cleanup_timer_cb scheduled

cleanup_timer_cb()
  ├── prepareForDestruction()
  │     └── screen->prepareForDestruction()   [idempotent guard]
  └── schedule transition_timer_cb(delay)

transition_timer_cb()
  └── createScreen(next_screen_target)   [dispatches to target]

─── LVGL deletes screen object ──────────────────────────────────
  └── onScreenDestroy()
        ├── prepareForDestruction()  (if not already called)
        ├── ui_manager.unregisterScreen(...)
        └── delete instance_ptr; ptr = nullptr
```

### Funzioni del ciclo di vita

| Funzione | Ruolo |
|---|---|
| `create()` | Costruisce l'elenco degli elementi, crea `ListMenuScreen`, lo registra in `UIManager` (con la sua `prepareForDestruction`, così che un overlay globale come l'avviso critico possa distruggere la schermata, vedi [ui_core.md](ui_core.md)), allega la callback `LV_EVENT_DELETE` |
| `onScreenDestroy()` | Callback di eliminazione di LVGL: invoca `prepareForDestruction()` se non è già stata eseguita, poi deregistra e libera la `ListMenuScreen` |
| `prepareForDestruction()` | Idempotente (tramite `ESP3D_PREPARE_DESTRUCTION_GUARD`): chiama `screen->prepareForDestruction()` per annullare i timer e le callback LVGL in sospeso |
| `cleanup_timer_cb()` | Viene eseguita dopo il rilascio del pulsante; chiama `prepareForDestruction()`, poi pianifica `transition_timer_cb` |
| `transition_timer_cb()` | Viene eseguita dopo `ESP3D_TRANSITION_SCREEN_DELAY_MS`; chiama `createScreen(next_screen_target)` |

### Layout comune dei pulsanti

| Posizione | Assegnazione predefinita | `languages_screen` |
|---|---|---|
| Pulsante 1 (sinistra) | OK | Set / Select |
| Pulsante 2 (centrale) | *(vuoto)* | Refresh |
| Pulsante 3 (destra) | Back | Back |

### Sicurezza della memoria

Tutte le chiamate `new` usano `std::nothrow` all'interno di un blocco `try/catch`. Un `std::bad_alloc` non gestito dentro una callback LVGL chiamerebbe `std::terminate` e riavvierebbe l'ESP32. In caso di errore la funzione registra l'errore e termina, lasciando intatta la schermata precedente.

Anche i vettori dell'elenco degli elementi racchiudono la loro costruzione in un `try/catch`: se l'allocazione fallisce a metà, `create()` rileva che l'elenco è vuoto o parziale e termina prima senza creare una schermata difettosa.

### Pattern di visualizzazione degli elementi

La callback `display*Item()` di ogni schermata segue lo stesso layout:

1. `lv_obj_clean(container)` — pulizia prima del ridisegno.
2. Se l'elemento è il valore attivo corrente: crea l'etichetta `LV_SYMBOL_OK` in `LV_ALIGN_LEFT_MID` con `ESP3D_INDICATOR_SUCCESS_COLOR`.
3. Crea l'etichetta di testo con offset `ESP3D_LIST_START_TEXT` e gestione dell'eccesso `LV_LABEL_LONG_DOT`.
4. Disabilita le barre di scorrimento sia sull'etichetta sia sul contenitore.

---

## Riferimento delle schermate

### `baudrate_screen`

**File:** `main/display/screens/baudrate_screen.cpp`

**Scopo:** Permette all'utente di scegliere una velocità seriale da `SupportedBaudList`. La modifica viene applicata immediatamente al driver UART senza riavvio.

#### Struttura dell'elemento

```cpp
struct BaudrateItem {
    uint32_t baudrate;   // e.g. 115200
    std::string display; // e.g. "115200 bps"
};
```

#### Flusso dei dati nella selezione

```
onBaudrateItemClick(item)
  ├── esp3dXsettings.writeUint32(esp3d_baud_rate, value)
  └── serialClient.change_baud_rate(value)        [or uartExtClient if active]
        └── on success → refresh_visible_items()  [update checkmark]
```

#### Note sul comportamento

- L'elenco degli elementi viene creato dalle costanti a tempo di compilazione specifiche della scheda `SupportedBaudList[]` / `SupportedBaudListSize`.
- Ogni voce è etichettata `"<value> bps"` usando la traduzione `ESP3DLabel::bps`.
- Quando `ESP3D_UART_EXT_FEATURE` è abilitato, la modifica in tempo reale del baud rate viene instradata a `uartExtClient.change_baud_rate()` se quello è il client di output attivo.
- **Navigazione:** Indietro → `ESP3DScreenType::settings`

---

### `polling_screen`

**File:** `main/display/screens/polling_screen.cpp`

**Scopo:** Permette all'utente di scegliere l'intervallo di polling del report di stato CNC da `SupportedPollingList`. La modifica viene applicata in tempo reale tramite il servizio GCode handler.

#### Struttura degli elementi

```cpp
struct PollingItem {
    uint32_t interval;   // milliseconds; 0 = disabled
    std::string display; // e.g. "200 ms", "1 sec", "None"
};
```

#### Flusso dei dati durante la selezione

```
onPollingItemClick(item)
  └── esp3dGcodeHandler.updateReportingInterval(interval_ms)
        ├── saves to NVS (esp3d_polling_interval)
        ├── updates live reporting timer
        └── on success → refresh_visible_items()  [update checkmark]
```

#### Note sul comportamento

- Formattazione della visualizzazione: `0` → `"None"`, `< 1000 ms` → `"X ms"`, `≥ 1000 ms` → `"X sec"`.
- **Vincolo di grblHAL:** i valori `> 1000 ms` vengono esclusi dall'elenco perché l'intervallo di auto-report `$481` di grblHAL è limitato a 1000 ms.
- La chiamata `updateReportingInterval()` gestisce in un solo passaggio sia la persistenza in NVS sia l'aggiornamento in tempo reale del timer.
- **Navigazione:** Indietro → `ESP3DScreenType::settings_list`

---

### `screen_timeout_screen`

**File:** `main/display/screens/screen_timeout_screen.cpp`

**Guardia di compilazione:** `ESP3D_BRIGHTNESS_CONTROL_FEATURE`

**Scopo:** Permette all'utente di scegliere un timeout di spegnimento automatico dello schermo da `SupportedTimeoutList`. La modifica viene salvata in NVS e applicata immediatamente allo subscriber del monitoraggio dell'attività.

#### Struttura degli elementi

```cpp
struct TimeoutItem {
    uint32_t timeout_seconds; // 0 = disabled
    std::string display;      // e.g. "30 sec", "5 min", "1 hour", "None"
};
```

#### Flusso dei dati nella selezione

```
onTimeoutItemClick(item)
  ├── esp3dXsettings.writeUint32(esp3d_screen_timeout, seconds)
  └── ActivityMonitoring::g_screenSubscriber.setTimeout(seconds * 1000)
        └── on success → refresh_visible_items()  [update checkmark]
```

#### Note sul comportamento

- Formattazione della visualizzazione: `0` → `"None"`, `< 60 s` → `"X sec"`, `< 3600 s` → `"X min"`, `≥ 3600 s` → `"X hour"`.
- Il valore del timeout viene convertito in millisecondi prima di essere passato a `ActivitySubscriber::setTimeout()`.
- Questa schermata è assente dalla build quando `ESP3D_BRIGHTNESS_CONTROL_FEATURE` non è definito. Anche `settings_list_screen` omette condizionalmente la sua voce di menu sotto la stessa guardia.
- **Navigazione:** Indietro → `ESP3DScreenType::settings_list`

---

### `output_selection_screen`

**File:** `main/display/screens/output_selection_screen.cpp`

**Guardia di compilazione:** `(ESP3D_BT_SERIAL_FEATURE || ESP3D_BT_BLE_FEATURE) || ESP3D_WIFI_FEATURE || ESP3D_UART_EXT_FEATURE`

**Scopo:** Permette all'utente di selezionare il client di output per la comunicazione CNC. Da a14 **ogni** modifica viene salvata in NVS e applicata con il riavvio della scheda, in ogni build.

#### Client disponibili (in base al flag della funzionalità)

| Tipo di client | Flag della funzionalità | Etichetta visualizzata |
|---|---|---|
| `serial` | sempre incluso | `ESP3DLabel::serial` |
| `bt_serial` | `ESP3D_BT_SERIAL_FEATURE` | `ESP3DLabel::bluetooth` |
| `bt_ble` | `ESP3D_BT_BLE_FEATURE` | `ESP3DLabel::bluetooth_ble` |
| `socket_client` | `ESP3D_SOCKET_CLIENT_FEATURE` | `ESP3DLabel::wifi` |
| `websocket_client` | `ESP3D_WS_CLIENT_SERVICE_FEATURE` | `ESP3DLabel::wifi_websocket` |
| `uart_ext` | `ESP3D_UART_EXT_FEATURE` | `ESP3DLabel::external_module` |

#### Indicatori di riga

Il client in esecuzione (`esp3dCommands.getOutputClient()`) e quello salvato (`esp3d_output_client` in NVS) possono essere diversi fino al prossimo avvio, quindi ogni riga mostra uno dei tre stati:

| Indicatore | Significato |
|---|---|
| `LV_SYMBOL_OK` (colore di successo) | In esecuzione e salvato: attivo e persistente |
| `->` (colore di successo) | In esecuzione, ma un altro client è salvato per il prossimo avvio |
| `LV_SYMBOL_WARNING` (colore di avviso) | Salvato per il prossimo avvio, non ancora in esecuzione |

Prima di a14 il client salvato mostrava immediatamente un segno di spunta, il che suggeriva che il passaggio era già avvenuto (segnalazione sul campo del 2026-10-14).

#### Flusso decisionale nella selezione

```
onOutputItemClick(item)
  ├── [item == running client?]      → beep, return
  ├── [item == client saved in NVS?] → beep, showRestartConfirmation(), return
  ├── writeByte(esp3d_output_client, new_client)
  ├── writeByte(esp3d_radio_mode, derived_radio_mode)
  ├── refresh the visible rows
  └── showRestartConfirmation()
        ├── [confirmed] → show_information("Board will restart...")
        │                  → esp_restart() after 2 s
        └── [cancelled] → stay; the row shows the warning icon
```

Facendo clic su una riga già salvata per il prossimo avvio viene proposto di nuovo il riavvio, così l'utente può attivarlo comunque dopo aver annullato.

#### Campi NVS scritti

| Campo | Tipo | Note |
|---|---|---|
| `esp3d_output_client` | `uint8_t` | Il `ESP3DClientType` selezionato |
| `esp3d_radio_mode` | `uint8_t` | Derivato dal tipo di client: `off`, `wifi_sta`, `bluetooth_serial`, `bluetooth_ble` |

#### Note sul comportamento

- Sia `esp3d_output_client` sia `esp3d_radio_mode` vengono scritti in modo atomico, così restano coerenti tra i riavvii.
- Ogni modifica richiede un riavvio. Il precedente passaggio in tempo reale tra seriale e WiFi è stato rimosso: `setOutputClient()` cambiava l'instradamento immediatamente, mentre `setModeAsync()` impiegava secondi a connettersi, e i byte in transito sul vecchio canale venivano tagliati a metà di una riga di G-code (segnalazione sul campo del 2026-10-14). BT e UART Ext hanno sempre richiesto un riavvio (stack radio, selezione del client all'avvio). Il vecchio ramo di applicazione in tempo reale è ancora presente nel sorgente ma non raggiungibile (`constexpr bool needs_restart = true`).
- `esp3d_radio_mode` viene derivato dal client: `bluetooth_serial` / `bluetooth_ble` per BT, `wifi_sta` per i client socket e WebSocket, `off` negli altri casi. Nelle build di debug che registrano i log sulla rete (`ESP3D_LOG_BACKEND` 3 = telnet o 4 = WebSocket) la modalità radio corrente viene mantenuta per seriale / UART Ext, così i log restano raggiungibili.
- Il puntatore alla funzione `prepareForDestruction` viene passato a `message_box_screen` in modo che la schermata corrente venga chiusa correttamente prima che appaia la finestra di dialogo.
- **Navigazione:** Indietro → `ESP3DScreenType::settings`

---

### `languages_screen`

**File:** `main/display/screens/languages_screen.cpp`, `main/display/screens/languages_screen.h`

**Scopo:** Consente all'utente di selezionare una lingua dell'interfaccia tra i pacchetti linguistici memorizzati nella partizione `ui_resources`. La modifica viene applicata immediatamente — non è necessario riavviare. Anche la barra del titolo si aggiorna per riflettere il nuovo locale.

#### Struttura `LanguageInfo` (da `languages_screen.h`)

```cpp
struct LanguageInfo {
    std::string code;    // e.g. "fr-fr", "default"
    std::string display; // e.g. "Français", "English"

    LanguageInfo(const std::string& c, const std::string& d) : code(c), display(d) {}
};
```

#### Flusso dei dati

```
create()
  └── build_language_list()
        ├── esp3dTranslationService.getLanguagesList()
        └── populate scanned_languages_ from values[] + labels[]
  └── ListMenuScreen(...)
  └── onScreenCreated() → select_current_language()

─── user taps item or Set button ────────────────────────────────
onLanguageItemClick(item)
  └── ui_manager.setLanguage(code)
        ├── on success → update_title_text(translate(select_language))
        └── refresh_visible_items()   [update checkmark]

─── user presses Refresh button ─────────────────────────────────
onRefreshButtonRelease()
  └── refresh_language_list()
        ├── build_language_list()          [re-read partition slots]
        ├── updateItemList(...)
        └── select_current_language()      [scroll to active entry]
```

#### Note sul comportamento

- I dati della lingua provengono da `esp3dTranslationService`, che legge direttamente dalla partizione `ui_resources` gli slot lingua disponibili: non è necessaria una scansione del filesystem e l'operazione è istantanea.
- `select_current_language()` scorre l'elenco fino alla voce il cui `code` corrisponde a `esp3dTranslationService.getLanguageCode()`, con fallback su `"default"` se nessuna è impostata.
- Dopo un cambio di lingua, `update_title_text()` viene chiamata con l'etichetta `select_language` ritradotta, così il titolo della schermata riflette immediatamente la nuova lingua.
- Il pulsante Refresh rilegge la partizione nel caso in cui un pacchetto lingua sia stato aggiunto tramite aggiornamento da scheda SD senza riavviare.
- **Navigazione:** Back → `ESP3DScreenType::settings`

---

### `range_editor_screen`

**File:** `main/display/screens/range_editor_screen.cpp`, `main/display/screens/range_editor_screen.h` (nuovo in a14)

**Scopo:** Editor generico per un valore intero limitato (ad esempio 0–100). Un arco mostra il valore nel suo intervallo, con il titolo sopra e, al centro, una descrizione facoltativa del valore corrente e il valore stesso. Non è una `ListMenuScreen`.

#### Controlli

| Input | Azione |
|---|---|
| Rotazione dell'encoder | Valore − / + un `step` per scatto |
| Pulsanti 0 / 2 (sinistra / destra) | `-` / `+`, oppure `Set` / `Back` |
| Pulsante 1 (centrale) | Alterna i pulsanti 0 / 2 tra le due modalità (si apre in modalità `-` / `+`) |
| Touch | L'arco può essere trascinato |

#### `RangeEditorScreenData`

| Campo | Ruolo |
|---|---|
| `title`, `unit` | Mostrato sopra l'arco / aggiunto al valore (ad esempio `%`). Il titolo viene copiato in `rangeEditorScreen::shared_title`, perché `translate()` restituisce un buffer condiviso |
| `min_value`, `max_value`, `step`, `value` | Intervallo, variazione per scatto o pressione, valore iniziale (limitato) |
| `describe(value, user_data)` | Testo facoltativo per il valore corrente |
| `on_change(value, user_data)` | Anteprima in tempo reale facoltativa a ogni modifica (ad esempio la luminosità) |
| `on_set(value, user_data)` | Chiamata su Set con il valore finale: salvarlo qui |
| `on_back(initial_value, user_data)` | Facoltativa, chiamata su Back (ad esempio per annullare un'anteprima) |
| `return_screen` | Schermata aperta dopo Set o Back |
| `prepare_current_screen_destruction` | Pulizia del chiamante, eseguita in un timer di 0 ms prima della creazione dell'editor |

#### Ciclo di vita

Stesso pattern di `inputScreen` / `messageBoxScreen` ([screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md), Pattern 3): il chiamante chiama `rangeEditorScreen::create(data)` direttamente dal proprio gestore di clic (senza `ESP3D_TRANSITION_START`). La pulizia del chiamante viene eseguita in un timer di 0 ms, poi l'editor viene creato in un timer differito. Set e Back tornano a `return_screen` con il flusso standard `ESP3D_TRANSITION_START`. L'arco usa `applyRangeArcStyle()` ([ui_core.md](ui_core.md)).

Chiamante attuale: `settings_list_screen` → `onWheelSensitivityClick()` (`ESP3D_HARDWARE_ENCODER_FEATURE`), che modifica `esp3d_jog_wheel_sensitivity` (0 = jog classico, 1–100 = proporzionale, vedi [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)).

---

## Riferimento dei chiamanti

La tabella seguente riassume da dove viene aperta ogni schermata e quale funzione attiva la transizione.

| Schermata | Aperta da | Funzione di attivazione |
|---|---|---|
| `baudrate_screen` | `settings_screen` | Callback della voce di menu del baud rate |
| `output_selection_screen` | `settings_screen` | Callback della voce di menu del client di output |
| `languages_screen` | `settings_screen` | Callback della voce di menu della lingua |
| `polling_screen` | `settings_list_screen` | `onPollingClick()` |
| `screen_timeout_screen` | `settings_list_screen` | `onScreenTimeoutClick()` |
| `range_editor_screen` | `settings_list_screen` | `onWheelSensitivityClick()` (chiamata diretta a `create()`, vedi sopra) |

Tutti i chiamanti delle schermate elenco usano la macro `ESP3D_TRANSITION_START`, che salva la posizione di scorrimento corrente (`last_selected_index`), prepara la schermata chiamante per la distruzione e pianifica la creazione della schermata di destinazione tramite `transition_timer_cb`.

---

## Documentazione correlata

- **[UI_Framework_&_Screens](UI_Framework_and_Screens.md)** — `ListMenuScreen`, `UIManager`, macro del ciclo di vita delle schermate, classe base `GenericScreen`
- **[Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md)** — `ESP3DSettings` (lettura/scrittura NVS), `ESP3DTranslationService`
- **[Communication_Transports](Communication_Transports.md)** — `ESP3DSerialClient` (`change_baud_rate`), `ESP3DSocketClient`, `ESP3DBTSerialClient`
- **[Network_&_Web_Services](Network_and_Web_Services.md)** — `ESP3DNetwork` (`setModeAsync`)
- **[CNC_Firmware_Integration](CNC_Firmware_Integration.md)** — `ESP3DGCodeHandlerService` (`updateReportingInterval`)
- **[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)** — Riferimento completo dell'architettura delle schermate
- **[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)** — Tempistiche delle transizioni e dettagli delle macro
- **[ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)** — Token di stile e uso di `applyLabelStyle` / `applyListNodeStyle`
- **[theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md)** — `ESP3D_INDICATOR_SUCCESS_COLOR` e token di colore correlati
- **[development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)** — Partizione `ui_resources`: formato binario dei pacchetti lingua e flusso di aggiornamento tramite scheda SD
