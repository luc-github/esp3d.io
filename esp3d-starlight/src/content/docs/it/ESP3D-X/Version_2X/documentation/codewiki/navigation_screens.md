---
title: "Schermate di navigazione"
---

# Schermate di navigazione

> **Modulo:** `cnc_shared > navigation_screens`
> **File:** `main/display/cnc/screens/main_screen.cpp`, `main/display/cnc/screens/information_screen.cpp`

---

## Panoramica

Il modulo `navigation_screens` contiene le due schermate che costituiscono il livello di navigazione principale dell'interfaccia della pulsantiera CNC.

- **Schermata principale** — hub radiale; prima schermata dopo lo splash. Fornisce l'accesso a tutte le schermate funzionali tramite un menu circolare. Contiene i componenti di overlay dello stato della connessione e dello stato del firmware. Gestisce il pulsante di blocco rivolto all'utente e reagisce in tempo reale alle variazioni della connessione CNC.
- **Schermata informazioni** — pannello di informazioni di sistema in sola lettura; raggiungibile dalla sezione 1 della schermata principale. Mostra otto righe etichettate con dati statici o risolti a runtime.

Entrambe le schermate seguono il protocollo di transizione sicura e sono basate sull'infrastruttura di base delle schermate. Nessuna delle due schermate esegue modifiche all'interfaccia all'interno di una callback di evento LVGL.

---

## Posizione nell'albero delle schermate

```
Splash
  └── Main  ←── this module
        ├── Settings
        ├── Information  ←── this module
        ├── Status
        ├── Jog
        ├── Files
        ├── Macros        (optional, NVS flag)
        ├── Probe         (optional, NVS flag)
        └── Change Tool   (optional, NVS flag; disabled for GRBL targets)
```

---

## Schermata principale

### File

| File | Namespace |
|---|---|
| `main/display/cnc/screens/main_screen.h` | `mainScreen` |
| `main/display/cnc/screens/main_screen.cpp` | `mainScreen` |

### API pubblica

```cpp
namespace mainScreen {
    void create();
}
```

`create()` è l'unico punto di accesso pubblico. Viene chiamato da `createScreen(ESP3DScreenType::main)` dal sistema di transizione.

---

### Classe base

`CircularMenuScreen` — aggiunge un selettore di sezioni radiale (`CircularMenuComponent`) alla base `GenericScreen`. Vedi [ui_core.md](ui_core.md) per l'infrastruttura di base delle schermate.

---

### Sezioni del menu circolare

La schermata principale definisce 8 sezioni in un array fisso `circular_menu_section_conf_t`. L'indice della sezione corrisponde direttamente all'`ESP3DScreenType` in `onMenuSectionRelease`:

| Indice | Icona | Etichetta | Schermata di destinazione | Sensibile al blocco | Abilitata |
|:---:|---|---|---|:---:|---|
| 0 | `settings_m` | `ESP3DLabel::settings` | `settings` | No | Sempre |
| 1 | `information_m` | `ESP3DLabel::information` | `information` | No | Sempre |
| 2 | `positions_m` | `ESP3DLabel::status` | `status` | No | Sempre |
| 3 | `jog_m` | `ESP3DLabel::jog` | `jog` | **Sì** | Sempre |
| 4 | `files_m` | `ESP3DLabel::files` | `files` | **Sì** | Sempre |
| 5 | `macros_m` | `ESP3DLabel::macros` | `macros` | **Sì** | NVS `esp3d_macros_enabled` |
| 6 | `probe_m` | `ESP3DLabel::probe` | `probe` | **Sì** | NVS `esp3d_probe_enabled` |
| 7 | `changetool_m` | `ESP3DLabel::change_tool` | `change_tool` | **Sì** | NVS `esp3d_change_tool_enabled`; **sempre `false`** per `TARGET_IS_GRBL` |

Le sezioni 0–2 sono accessibili indipendentemente dallo stato del blocco. Le sezioni 3–7 sono disabilitate quando l'interfaccia è bloccata. Le sezioni 5–7 possono anche essere rimosse a runtime dalle impostazioni NVS.

Alla prima visualizzazione del menu, `activateFirstAllowedSection()` seleziona la prima sezione che è sia abilitata sia consentita nello stato di blocco corrente.

---

### Pulsanti virtuali

| Indice del pulsante | Ruolo | Icona | Condizione |
|:---:|---|---|---|
| 0 (pulsante 1) | OK — conferma la sezione evidenziata | `ok_b` | Sempre visibile |
| 1 (pulsante 2) | Vuoto (nessuna azione) | — | Sempre vuoto |
| 2 (pulsante 3) | Commutazione Blocco / Sblocco | `lock_b` / `unlock_b` | Mostrato solo quando è connesso e `getHideLock()` è false |

**Comportamento del pulsante OK:** `onOKButtonPress` chiama `simulate_click()` sulla sezione corrente se l'azione è consentita; `onOKButtonRelease` chiama `releaseSection()` per completare il gesto di tocco.

**Comportamento del pulsante di blocco:** `onLockButtonPress` commuta immediatamente `userSetLockState()`, aggiorna l'icona del pulsante, riesegue `activateFirstAllowedSection()` e riproduce `ESP3D_LOCK_BEEP` o `ESP3D_UNLOCK_BEEP` (a14: lo sblocco ha il proprio evento sonoro, in precedenza usava il beep di selezione). Lo stato del blocco viene persistito tramite `UIManager`.

---

### Sistema di blocco sensibile alla connessione

La schermata principale gestisce due livelli di blocco indipendenti tramite `UIManager`:

| Livello | Persistito | Impostato da | Azzerato da |
|---|:---:|---|---|
| **Blocco utente** (`userSetLockState`) | Sì (NVS) | Pressione del pulsante di blocco | Pressione del pulsante di blocco |
| **Blocco di sistema** (`systemSetLockState`) | No | Evento di disconnessione | Evento di connessione |

`getLockState()` restituisce `true` se uno dei due livelli è attivo.

**Al momento di `create()`:**
1. `locked_at_startup_` acquisisce da NVS l'attuale stato del blocco utente.
2. Se la connessione CNC è già `"C"` (Connessa), il blocco di sistema viene azzerato immediatamente e il blocco utente viene ripristinato a `locked_at_startup_`.
3. Se non è connesso, il blocco di sistema viene impostato su `true` e il pulsante di blocco viene nascosto.

**Al cambio di stato della connessione** (`onConnectionStatusUpdate`):

```
status == "C"  →  systemSetLockState(false)
               →  userSetLockState(locked_at_startup_)
               →  show lock button
               →  update button icon to current user lock state

status != "C"  →  hide lock button
               →  systemSetLockState(true)
```

`ESP3D_NO_CONNECTION_LOCK_FEATURE` (flag di build per lo sviluppo): forza `is_connected = true` in modo che il pulsante di blocco sia sempre visibile e possa essere provato senza un collegamento CNC attivo. Il blocco di sistema stesso resta rilasciato.

---

### Sottoscrizione del valore `server_status`

`onScreenCreated()` si sottoscrive a `ESP3DValuesIndex::server_status` tramite `esp3dXValues.subscribe()`. La callback `onConnectionStatusUpdate` viene invocata a ogni cambio di stato:

| Valore | Significato |
|---|---|
| `"C"` | Connesso a CNC |
| `"T"` | In tentativo (connessione in corso) |
| `"U"` | Sconosciuto |
| `"?"` | Disconnesso / connessione persa |

La sottoscrizione viene rimossa in `prepareForDestruction()` tramite `esp3dXValues.unsubscribe()` prima che qualsiasi oggetto LVGL venga invalidato. Vedi [values.md](values.md) per l'intero sistema di sottoscrizione di `ESP3DValues`.

---

### Componenti di overlay

Vengono creati due componenti di overlay all'interno di `main_screen_obj_instance->getContainer()`:

| Componente | Classe | Modalità di guasto |
|---|---|---|
| `ConnectionStatusComponent` | `components/connection_status.h` | Degradato: la schermata resta utilizzabile, overlay omesso |
| `FirmwareStatusComponent` | `components/firmware_status.h` | Degradato: la schermata resta utilizzabile, overlay omesso |

Entrambi i componenti ricevono `prepareForDestruction` come callback, così possono avviare una transizione di schermata verso `ESP3DScreenType::main` dai propri gestori di eventi senza tenere un puntatore diretto allo spazio dei nomi della schermata. Vedi [ui_components.md](ui_components.md).

Ordine di distruzione in `onScreenDestroy`:
1. `connection_status_component` viene eliminato per primo.
2. `firmware_status_component` viene eliminato per secondo.
3. La schermata viene deregistrata da `UIManager`.
4. `main_screen_obj_instance` viene eliminato per ultimo.

---

### ActivityMonitoring

`ActivityMonitoring::setup()` viene chiamato dentro `create()`, non nella schermata di avvio. Questo è intenzionale: il monitoraggio dell'attività non deve iniziare prima che la schermata principale sia pronta, perché le sue callback di inattività possono innescare transizioni di schermata. Vedi [activity_monitoring.md](activity_monitoring.md).

---

### Variabili di stato a livello di modulo

```cpp
lv_timer_t *transition_timer;                    // created by cleanup_timer_cb
static lv_timer_t *cleanup_timer;                // created by ESP3D_TRANSITION_START
static bool is_prepared_for_destruction_;
static bool cleanup_executed_;
static ESP3DScreenType next_screen_target;
ConnectionStatusComponent *connection_status_component;
FirmwareStatusComponent   *firmware_status_component;
CircularMenuScreen        *main_screen_obj_instance;
static bool locked_at_startup_;                  // user lock state captured at create()
```

---

### Ciclo di vita

```
mainScreen::create()
    │
    ├── ActivityMonitoring::setup()
    ├── ESP3D_TRANSITION_RESET(...)          reset transition state
    ├── locked_at_startup_ = userGetLockState()
    ├── [optional] systemSetLockState(true)  if not connected at creation
    ├── new (nothrow) CircularMenuScreen(...)  LVGL screen + menu
    ├── showMenu()
    ├── new (nothrow) ConnectionStatusComponent(...)  overlay (degraded on failure)
    ├── new (nothrow) FirmwareStatusComponent(...)    overlay (degraded on failure)
    ├── ui_manager.registerScreen(main, ...)
    ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
    └── onScreenCreated()
            ├── esp3dXValues.subscribe(server_status, onConnectionStatusUpdate)
            ├── sync lock state with current server_status
            ├── configure lock button visibility
            └── activateFirstAllowedSection()

--- user selects a menu section ---

onMenuSectionRelease(section_id, duration_ms)
    └── ESP3D_TRANSITION_START(cleanup_timer, ..., cleanup_timer_cb)

cleanup_timer_cb()  [0 ms — runs outside LVGL event context]
    └── ESP3D_CLEANUP_TIMER_BODY(...)
            ├── prepareForDestruction()
            │       ├── esp3dXValues.unsubscribe(server_status, ...)
            │       ├── connection_status_component->prepareForDestruction()
            │       ├── firmware_status_component->prepareForDestruction()
            │       └── screen->prepareForDestruction()
            └── lv_timer_create(transition_timer_cb, ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb()  [ESP3D_TRANSITION_SCREEN_DELAY_MS later]
    └── createScreen(next_screen_target)

--- LVGL destroys the old screen object ---

onScreenDestroy(LV_EVENT_DELETE)
    ├── [emergency] prepareForDestruction() if not already called
    ├── delete connection_status_component
    ├── delete firmware_status_component
    ├── ui_manager.unregisterScreen(main)
    └── delete main_screen_obj_instance
```

---

### Sicurezza dell'allocazione

`CircularMenuScreen`, `ConnectionStatusComponent` e `FirmwareStatusComponent` sono tutti allocati con `new (std::nothrow)` all'interno di un `try/catch`. Un `std::bad_alloc` non gestito nel contesto del task LVGL chiamerebbe `std::terminate` e riavvierebbe la scheda.

- Fallimento di `CircularMenuScreen` → `create()` restituisce immediatamente; nessuna schermata viene mostrata.
- Fallimento di una delle due overlay → la schermata continua in modalità degradata; nessun lancio di eccezione.
- Fallimento di `ui_manager.registerScreen` → viene lanciata `std::runtime_error` (errore fatale; la schermata non può funzionare senza la registrazione in UIManager).

---

## Schermata informazioni

### File

| File | Namespace |
|---|---|
| `main/display/cnc/screens/information_screen.h` | `informationScreen` |
| `main/display/cnc/screens/information_screen.cpp` | `informationScreen` |

### API pubblica

```cpp
namespace informationScreen {
    void create();
}
```

### Classe base

`GenericScreen` — classe base che fornisce lo schermo LVGL, il contenitore a schermo intero e i pulsanti virtuali. Nessuna componente del menu rotativo. Vedi [ui_core.md](ui_core.md).

---

### Pulsanti virtuali

| Indice del pulsante | Ruolo | Icona |
|:---:|---|---|
| 0 (pulsante 1) | Vuoto | — |
| 1 (pulsante 2) | Vuoto | — |
| 2 (pulsante 3) | Indietro → torna a `main` | `back_b` |

`onBackButtonPress` riproduce `ESP3D_BACK_BEEP`. `onBackButtonRelease` chiama `ESP3D_TRANSITION_START` con destinazione `ESP3DScreenType::main` (definita tramite la costante `RETURN_SCREEN`).

---

### Righe di contenuto

La schermata visualizza 8 etichette allineate a sinistra, impilate verticalmente, con:

```cpp
const int line_height = ESP3D_MENU_LINE_HEIGHT - 1;
```

La riduzione di 1 px impedisce che l'ultima riga (numero di assi) venga tagliata dal bordo inferiore del contenitore.

**Posizionamento delle righe (a14):** ogni etichetta viene posizionata da `placeInfoLine()`: larghezza piena del contenitore (risolta al momento del layout, quindi segue la rotazione del contenitore), il precedente offset sinistro (`ESP3D_BUTTON_VERTICAL_OFFSET`) come padding sinistro e destro, un'altezza massima di una riga e `LV_LABEL_LONG_DOT`, così un testo lungo termina con `...` invece di eccedere lo schermo (la modalità long richiede un'altezza limitata, altrimenti l'etichetta va a capo).

| Riga | Chiave etichetta | Origine dati | Valore di riserva |
|:---:|---|---|---|
| 0 | `version` | `ESP3D_X_VERSION` (costante a tempo di compilazione) | — |
| 1 | `target_firmware` | `ESP3DValuesIndex::fw_version` → `target_fw_info` | `ESP3D_TARGET_NAME` |
| 2 | `unit` | `ESP3DValuesIndex::current_unit` (`"1"` = pollici, altrimenti mm) | — |
| 3 | `communications` | `esp3dCommands.getOutputClient()` (switch + guardie di compilazione) | `"???"` |
| 4 | `board_name` | `ESP3DValuesIndex::board_name` → `target_fw_info` | `ESP3D_TARGET_NAME` |
| 5 | `ui_language` | `esp3dTranslationService.translate(ESP3DLabel::language)` | — |
| 6 | `lock_state` | `ui_manager.getLockState()` | — |
| 7 | `axis_count` | `ESP3DValuesIndex::axis_count` | — |

**Firmware di destinazione (riga 1) e nome della scheda (riga 4)** usano lo stesso fallback a due passaggi: valore primario → `target_fw_info` → `ESP3D_TARGET_NAME`. Il fallback si attiva quando il valore è vuoto o `"?"` (non ancora ricevuto dal controller CNC).

Il testo delle etichette viene risolto al momento di `create()`. La schermata è statica: i valori non vengono aggiornati mentre è visualizzata. Uscendo e tornando si vedranno valori aggiornati.

---

### Mappatura delle modalità di comunicazione

La riga 3 viene costruita con `esp3dCommands.getOutputClient()` e con protezioni a tempo di compilazione:

| `ESP3DClientType` | Stringa visualizzata | Guardia |
|---|---|---|
| `serial` | `ESP3DLabel::serial` | sempre |
| `uart_ext` | `ESP3DLabel::external_module` | `#if ESP3D_UART_EXT_FEATURE` |
| `bt_serial` | `ESP3DLabel::bluetooth` | sempre |
| `bt_ble` | `ESP3DLabel::bluetooth_ble` | sempre |
| `socket_client` | `ESP3DLabel::socket_tcp` | `#if ESP3D_SOCKET_CLIENT_FEATURE` |
| `websocket_client` | `ESP3DLabel::wifi_websocket` | `#if ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| predefinito | `"???"` | — |

Vedi [esp3d_commands.md](esp3d_commands.md) per l'implementazione di `getOutputClient()`.

---

### Ciclo di vita

```
informationScreen::create()
    │
    ├── ESP3D_TRANSITION_RESET(...)
    ├── new (nothrow) GenericScreen(...)
    ├── showContainerFrame(true)
    ├── [create 8 lv_label objects with line_height stride]
    ├── ui_manager.registerScreen(information, ...)
    ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
    └── rotateContainer(ui_manager.getOrientationAngle())

--- back button release ---

onBackButtonRelease()
    └── ESP3D_TRANSITION_START(cleanup_timer, ..., RETURN_SCREEN=main)

cleanup_timer_cb()  [0 ms]
    └── prepareForDestruction()
            └── screen->prepareForDestruction()
        lv_timer_create(transition_timer_cb, ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb()
    └── createScreen(ESP3DScreenType::main)

onScreenDestroy(LV_EVENT_DELETE)
    ├── [emergency] prepareForDestruction() if not already called
    ├── ui_manager.unregisterScreen(information)
    └── delete information_screen_obj_instance
```

`rotateContainer()` viene chiamato dopo la creazione di tutti gli oggetti LVGL, così che la trasformazione di orientamento si applichi al container completamente costruito in un solo passaggio.

---

### Sicurezza dell'allocazione

L'istanza di `GenericScreen` usa `new (std::nothrow)` con un controllo esplicito di nullità/validità. In caso di errore, `create()` elimina l'oggetto parziale e termina anticipatamente (senza lanciare eccezioni). La schermata semplicemente non viene mostrata. Il fallimento di `registerScreen` lancia `std::runtime_error`.

---

## Pattern di transizione condiviso

Entrambe le schermate implementano lo stesso identico protocollo a due timer:

```
button release  (runs inside LVGL event dispatch — nothing can be invalidated here)
    └── ESP3D_TRANSITION_START  →  creates cleanup_timer (0 ms)

cleanup_timer_cb  (next LVGL scheduler cycle — safe to invalidate objects)
    ├── prepareForDestruction()
    └── creates transition_timer (ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb
    └── createScreen(next_screen_target)

LV_EVENT_DELETE  (LVGL tears down the old screen object)
    └── deallocate objects + unregister from UIManager
```

Il timer di pulizia da 0 ms è obbligatorio perché `prepareForDestruction()` invalida gli oggetti LVGL a cui il dispositivo di input (`indev`) potrebbe fare ancora riferimento durante il tick corrente. Rimandare l'operazione al ciclo LVGL successivo garantisce che l'handler degli eventi abbia terminato prima che qualsiasi oggetto venga toccato.

Macro principali:

| Macro | Scopo |
|---|---|
| `ESP3D_TRANSITION_RESET` | Azzera tutto lo stato della transizione in `create()` |
| `ESP3D_TRANSITION_START` | Protegge da un avvio doppio; crea `cleanup_timer` |
| `ESP3D_CLEANUP_TIMER_BODY` | Corpo del timer da 0 ms; chiama `prepareForDestruction()`, poi crea `transition_timer` |
| `ESP3D_TRANSITION_TIMER_BODY` | Corpo del timer di ritardo; chiama `createScreen()` |
| `ESP3D_PREPARE_DESTRUCTION_GUARD` | Guardia di idempotenza all'inizio di `prepareForDestruction()` |

---

## Documentazione correlata

- [ui_core.md](ui_core.md) — classi base `GenericScreen` e `CircularMenuScreen`
- [ui_components.md](ui_components.md) — `ConnectionStatusComponent` e `FirmwareStatusComponent`
- [system_lifecycle_screens.md](system_lifecycle_screens.md) — schermata di avvio e sequenza di boot
- [settings_selection_screens.md](settings_selection_screens.md) — schermata delle impostazioni (sezione 0 del menu principale)
- [values.md](values.md) — sistema di sottoscrizione di `ESP3DValues`, indice `server_status`
- [translations.md](translations.md) — chiavi di `ESP3DLabel` e servizio di traduzione
- [activity_monitoring.md](activity_monitoring.md) — `ActivityMonitoring::setup()` chiamata qui
- [esp3d_commands.md](esp3d_commands.md) — `getOutputClient()` usato nella schermata delle informazioni


## Documenti di progettazione (repository)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
