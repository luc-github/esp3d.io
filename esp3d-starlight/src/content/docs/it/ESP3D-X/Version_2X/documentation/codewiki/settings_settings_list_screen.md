---
title: "Schermata dell'elenco delle impostazioni"
---

# Schermata dell'elenco delle impostazioni

## Panoramica

La **Schermata dell'elenco delle impostazioni** (`settings_settings_list_screen`) è una schermata dell'interfaccia basata su un elenco scorrevole che espone tutte le impostazioni della pulsantiera configurabili dall'utente. Rappresenta il secondo livello della gerarchia delle impostazioni, raggiungibile selezionando la sezione **Editor delle impostazioni** dalla schermata principale [Schermata delle impostazioni](settings_settings_screen.md).

La schermata è costruita sopra [`ListMenuScreen`](ui_components.md) e presenta un elenco piatto e scorrevole di voci di impostazione eterogenee. Ogni voce è di uno di due tipi comportamentali:

| Tipo | Comportamento |
|---|---|
| **Navigazione** | Tap/OK apre una schermata secondaria (input, scansione, conferma) |
| **Commutazione** | Tap/OK inverte sul posto un valore booleano NVS; la spunta si aggiorna immediatamente |

Tutte le voci, le loro etichette e il loro stato di abilitazione/visibilità vengono risolti a **runtime** in base al trasporto attivo, ai flag di build e ai valori NVS, rendendo l'elenco completamente adattivo alla variante di firmware corrente e alla modalità di connessione.

---

## Architettura

### Posizione nella gerarchia delle schermate

```mermaid
graph TD
    MAIN["Schermata principale<br/>(main_screen)"]
    SETTINGS["Schermata impostazioni<br/>(settings_screen)<br/>CircularMenu"]
    LIST["Schermata elenco impostazioni<br/>(settings_list_screen)<br/>← modulo corrente →"]
    POLLING["Schermata polling"]
    TIMEOUT["Schermata timeout dello schermo"]
    INPUT["Schermata di input<br/>(testo / numerico / PIN / elenco)"]
    MSG["Schermata casella di messaggio<br/>(conferma / informazioni)"]

    MAIN -->|"Sezione impostazioni"| SETTINGS
    SETTINGS -->|"Sezione editor impostazioni"| LIST
    LIST -->|"Polling"| POLLING
    LIST -->|"Timeout schermo"| TIMEOUT
    LIST -->|"Estensioni file / SSID / password<br/>Indirizzo server / porta / percorso WS<br/>PIN di autenticazione / passkey / passi / feedrate"| INPUT
    LIST -->|"Dimentica WiFi / Dimentica host BT"| MSG
    LIST -->|"Pulsante Indietro"| SETTINGS

    style LIST fill:#2a4a7a,color:#fff,stroke:#5588cc
```

### Diagramma delle relazioni tra i componenti

```mermaid
classDiagram
    class settingsListScreen {
        +create()
        -initializeSettingItems()
        -displaySettingItem()
        -onSettingItemClick()
        -toggleSetting()
        -prepareForDestruction()
        -onScreenDestroy()
        -cleanup_timer_cb()
        -transition_timer_cb()
    }

    class ListMenuScreen {
        +ListMenuScreen(parent, host_screen, title, items, ...)
        +getListMenu() ListMenuComponent
        +prepareForDestruction()
        +isValid() bool
        +getScreen() lv_obj_t
        +rotateContainer(angle)
    }

    class SettingItem {
        +ESP3DLabel label
        +SettingType type
        +ESP3DSettingIndex setting_index
        +on_click() void
        +int8_t axis_index
    }

    class JogSettingAxisData {
        +char axis_letter
        +ESP3DSettingIndex steps_index
        +ESP3DSettingIndex feedrate_index
    }

    class UIManager {
        +registerScreen()
        +unregisterScreen()
        +getComponent()
        +getOrientationAngle()
        +applyLabelStyle()
        +tagListNodeStatusColor()
    }

    class ESP3DSettings {
        +readByte()
        +writeByte()
        +readString()
        +writeString()
        +readUint32()
        +writeUint32()
        +getSettingPtr()
    }

    class ESP3DValues {
        +get_value(axis_names)
    }

    class ESP3DTranslationService {
        +translate(ESP3DLabel)
        +translate(ESP3DLabel, char)
    }

    settingsListScreen --> ListMenuScreen : crea e possiede
    settingsListScreen --> SettingItem : contiene un vettore di
    settingsListScreen --> JogSettingAxisData : usa un array statico
    settingsListScreen --> UIManager : registra la schermata
    settingsListScreen --> ESP3DSettings : legge/scrive NVS
    settingsListScreen --> ESP3DValues : legge axis_names
    settingsListScreen --> ESP3DTranslationService : traduce le etichette
    ListMenuScreen --> UIManager : stile applicato tramite
```

---

## Strutture dati principali

### `SettingItem`

Descrive una singola riga nell'elenco delle impostazioni. Tutte le righe sono memorizzate in un `std::vector<SettingItem>` costruito una sola volta, al momento della creazione della schermata, da `initializeSettingItems()`.

```cpp
struct SettingItem {
    ESP3DLabel        label;          // Translated display text key
    SettingType       type;           // Navigation | Toggle
    ESP3DSettingIndex setting_index;  // NVS key (toggles), or unknown_index for navigation
    void (*on_click)();               // Navigation handler; nullptr for pure toggles
    int8_t            axis_index;     // 0-5 for jog rows (X/Y/Z/A/B/C), -1 otherwise
};
```

### Enum `SettingType`

```cpp
enum class SettingType : uint8_t {
    Navigation = 0,   // Opens another screen
    Toggle     = 1    // Reads/writes a boolean NVS byte in place
};
```

### `JogSettingAxisData`

Un array statico a tempo di compilazione che associa gli indici degli assi (0–5) alle relative chiavi di impostazione NVS. Utilizzato da `openJogStepsEditor()` e `openJogFeedrateEditor()`.

```cpp
// Static table — one entry per axis
static const JogSettingAxisData jog_axis_configs[] = {
    {'X', esp3d_x_jog_steps, esp3d_x_jog_feedrates},
    {'Y', esp3d_y_jog_steps, esp3d_y_jog_feedrates},
    {'Z', esp3d_z_jog_steps, esp3d_z_jog_feedrates},
    {'A', esp3d_a_jog_steps, esp3d_a_jog_feedrates},
    {'B', esp3d_b_jog_steps, esp3d_b_jog_feedrates},
    {'C', esp3d_c_jog_steps, esp3d_c_jog_feedrates},
};
```

Le lettere di visualizzazione degli assi vengono risolte a runtime tramite `ESP3DValuesIndex::axis_names` (per rispettare la rinomina UVW di grblHAL con `$376`), con fallback alla lettera statica quando l'observable non è impostato o è vuoto per quella posizione.

---

## Catalogo delle voci di impostazione

Tutte le voci vengono costruite in un unico `std::vector` piatto da `initializeSettingItems()` e presentate nell'ordine descritto di seguito.

### 1 — Impostazioni di navigazione (aprono una schermata secondaria)

```mermaid
graph LR
    subgraph "Sempre visibile"
        POLL[Intervallo di polling]
    end
    subgraph "Condizionale in base a build/trasporto"
        TO["Timeout dello schermo<br/>BRIGHTNESS_CONTROL"]
        EXT["Estensioni file<br/>non grblHAL"]
        AUTH["PIN BT / passkey BLE<br/>BT_SERIAL o BT_BLE"]
        FBT["Dimentica host BT<br/>BT_SERIAL o BT_BLE"]
        SSID["WiFi SSID<br/>WIFI_FEATURE"]
        PWD["Password WiFi<br/>WIFI_FEATURE"]
        FW["Dimentica WiFi<br/>WIFI_FEATURE"]
        SA["Indirizzo server<br/>IP_CNC_CLIENT"]
        SP["Porta server<br/>IP_CNC_CLIENT"]
        WS["Percorso WS<br/>WS_CLIENT_SERVICE"]
        WHEEL["Sensibilità della rotella<br/>HARDWARE_ENCODER"]
    end

    POLL --> POLLING_SCR[polling_screen]
    TO   --> TIMEOUT_SCR[screen_timeout_screen]
    EXT  --> INPUT_SCR["input_screen - testo"]
    AUTH --> INPUT_SCR
    FBT  --> MSG_SCR["message_box_screen - conferma"]
    SSID --> INPUT_SCR
    PWD  --> INPUT_SCR
    FW   --> MSG_SCR
    SA   --> INPUT_SCR
    SP   --> INPUT_SCR
    WS   --> INPUT_SCR
    WHEEL --> RANGE_SCR["range_editor_screen - 0..100"]
```

**Sensibilità della rotella (a14, `ESP3D_HARDWARE_ENCODER_FEATURE`):** `onWheelSensitivityClick()` apre [l'editor di intervallo](settings_selection_screens.md) su `esp3d_jog_wheel_sensitivity` (0–100, passo 1), tornando a `settings_list`. La descrizione sotto l'arco è Disattivata (0), Bassa (1–33), Media (34–66) o Alta (67–100); `on_set` scrive il byte in NVS. La schermata di jog la legge all'apertura: 0 = jog classico con la manovella, 1–100 = l'avanzamento segue la velocità della rotella e il passo successivo viene usato al di sopra di una soglia di velocità (vedi [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)).

### 2 — Impostazioni a interruttore (invertimento booleano in situ)

| Etichetta | Chiave NVS | Condizione |
|---|---|---|
| Macro | `esp3d_macros_enabled` | Sempre visibile |
| Sonda | `esp3d_probe_enabled` | Sempre visibile |
| Cambio utensile | `esp3d_change_tool_enabled` | Nascosta su GRBL |
| Ignora il focus di sicurezza | `esp3d_bypass_safety_focus` | Sempre visibile |
| Mostra tutti gli assi | `esp3d_jog_show_all_axes` | Sempre visibile, sopra le righe degli assi di jog |
| Comandi nell'unità di posizione | `esp3d_jog_position_unit` | Interruttore, sempre visibile, subito dopo Mostra tutti gli assi |
| Modalità MPG | `esp3d_mpg_enabled` | Solo grblHAL; nascosta con trasporto Telnet/WebSocket |
| Scambia RX/TX | `esp3d_swap_rx_tx` / `esp3d_uart_ext_swap_rxtx` | Solo con trasporto seriale o UART ext |

Quando un interruttore viene commutato, `toggleSetting()` immediatamente:
1. Legge il byte NVS corrente.
2. Lo inverte e lo riscrive.
3. Applica gli effetti collaterali specifici dell'elemento (vedi tabella sottostante).
4. Chiama `refresh_visible_items()` per ridisegnare le righe visibili (aggiorna il simbolo ✓/✗ senza un ricaricamento completo della schermata).

Effetti collaterali per interruttore:

| Interruttore | Effetto collaterale |
|---|---|
| **Macro abilitate** | `macroManager::loadFromFile()` |
| **Macro disabilitate** | `macroManager::clearAllMacros()` + `markClean()` |
| **Modalità MPG** (grblHAL) | `esp3dGcodeHandler.requestMpgModeReload()`: applicata subito dal task host, senza riavvio (dal 2026-12-03) |
| **Scambia RX/TX** | Chiama a caldo `serialClient.swap_rx_tx()` o `uartExtClient.swap_rx_tx()` |
| **Mostra tutti gli assi** | Ricostruisce l'elenco (`initializeSettingItems()` + `updateItemList()`) in un timer one-shot da 0 ms — le righe non vengono mai eliminate all'interno della propria callback di evento — mantenendo la vista: stessa prima riga visibile, stessa riga selezionata (`move_to_index()` sulla ex ultima riga visibile, poi sulla selezione) |

### 3 — Impostazioni di jog (navigazione per asse verso l'input)

Sei assi × due parametri = fino a 12 voci di jog. **Mostra tutti gli assi** disattivato (predefinito): vengono mantenute solo le righe degli assi rilevati (`axis_count`, "3" prima della connessione, limitato a 3..6); attivato: i 6 assi. Ognuna apre una `input_screen` con un tipo di tastiera specifico:

| Voce | Tipo di tastiera | Chiave NVS |
|---|---|---|
| Passi di `<Axis>` | `NumericListFloat` | `esp3d_<axis>_jog_steps` |
| Avanzamenti di `<Axis>` | `NumericListInt` | `esp3d_<axis>_jog_feedrates` |

**Sezioni di unità (a14):** per gli assi lineari (X, Y, Z) gli elenchi contengono una sezione per unità (`mm;…;in;…`). L'editor viene aperto con `unit_sections = true` e un tasto di commutazione mm/in sulla tastiera; si apre sulla sezione dell'unità di jog corrente (`isMachineInInches()`: l'unità di report quando `esp3d_jog_position_unit` è attivo, altrimenti l'unità di lavoro G20/G21). Le etichette delle unità sono `mm` / `in` per i passi e `mm/min` / `in/min` per gli avanzamenti. Il titolo e le etichette vengono copiati in buffer locali, perché `translate()` restituisce un buffer condiviso. Gli assi rotativi (A, B, C) sono in gradi, senza sezioni. Vedi [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md).

```mermaid
graph TD
    subgraph "Asse X (idx 0)"
        XS[Passi X] --> I1["input_screen - NumericListFloat"]
        XF[Velocità di avanzamento X] --> I2["input_screen - NumericListInt"]
    end
    subgraph "Da Y (idx 1) a C (idx 5)"
        DOT["(stesso schema a due voci per ogni asse)"]
    end
```

---

## Ciclo di vita della schermata

```mermaid
sequenceDiagram
    participant Caller as settings_screen
    participant SLS as settingsListScreen::create()
    participant LMS as ListMenuScreen
    participant UM as UIManager
    participant LVGL as LVGL

    Caller->>SLS: create()
    SLS->>SLS: initializeSettingItems() - costruisce il vettore di SettingItem
    SLS->>LMS: new ListMenuScreen(type, title, items, display_cb, click_cb, buttons)
    LMS->>LVGL: lv_obj_create, lv_list_create, ecc.
    SLS->>UM: registerScreen(settings_list, screen_obj, prepareForDestruction)
    SLS->>LVGL: lv_obj_add_event_cb(screen, onScreenDestroy, LV_EVENT_DELETE)
    SLS->>LMS: rotateContainer(orientation_angle)
    SLS->>LMS: move_to_index(last_selected_index)

    Note over SLS,LMS: La schermata è attiva - l'utente scorre e interagisce

    Caller->>SLS: Pulsante Indietro premuto - onBackButtonRelease()
    SLS->>SLS: ESP3D_TRANSITION_START - imposta next_screen_target = settings
    SLS->>LVGL: avvia cleanup_timer
    LVGL-->>SLS: cleanup_timer_cb viene attivato - chiama prepareForDestruction()
    LVGL-->>SLS: transition_timer_cb viene attivato - chiama createScreen(settings)
    LVGL-->>SLS: LV_EVENT_DELETE viene attivato - onScreenDestroy()
    SLS->>UM: unregisterScreen(settings_list)
    SLS->>SLS: elimina settings_list_screen_obj_instance
```

### Pattern di sicurezza durante la distruzione

La schermata usa una protezione a due flag per impedire una doppia pulizia, indipendentemente dal percorso (navigazione dell'utente oppure eliminazione avviata da LVGL) che innesca la distruzione:

- `is_prepared_for_destruction_` — impostato una volta da `prepareForDestruction()`; le chiamate successive sono no-op protetti da `ESP3D_PREPARE_DESTRUCTION_GUARD`.
- `cleanup_executed_` — protezione di idempotenza aggiuntiva all'interno della macro.

`onScreenDestroy()` (la callback `LV_EVENT_DELETE`) chiama essa stessa `prepareForDestruction()` se il percorso di transizione normale non l'ha già fatto, così la distruzione avviata da LVGL (ad esempio da un cambio di schermata genitore) è sempre pulita.

L'indice selezionato viene persistito nella variabile di scope del file `last_selected_index`, così la lista rientra sulla stessa riga quando l'utente torna da una schermata secondaria.

---

## Diagrammi del flusso di dati

### Interazione con l'attivazione/disattivazione di un'impostazione

```mermaid
flowchart TD
    USER[L'utente tocca la riga o preme OK] --> CLICK[onSettingItemClick]
    CLICK -->|SettingType::Toggle| TOGGLE["toggleSetting(index, label)"]
    TOGGLE --> READ[readByte da NVS]
    READ --> INVERT[new_value = !current]
    INVERT --> WRITE[writeByte su NVS]
    WRITE --> SPECIAL{Occorrono effetti\ncollaterali?}
    SPECIAL -->|Macro abilitate| LOAD[macroManager::loadFromFile]
    SPECIAL -->|Macro disabilitate| CLEAR[macroManager::clearAllMacros + markClean]
    SPECIAL -->|Modalità MPG su grblHAL| INFO[requestMpgModeReload - nessun riavvio]
    SPECIAL -->|Scambia RX/TX| SWAP["serialClient / uartExtClient .swap_rx_tx()"]
    SPECIAL -->|Nessuno| REFRESH[refresh_visible_items]
    LOAD --> REFRESH
    CLEAR --> REFRESH
    INFO --> REFRESH
    SWAP --> REFRESH
```

### Interazione delle impostazioni di navigazione

```mermaid
flowchart TD
    USER[L'utente tocca la riga o preme OK] --> CLICK[onSettingItemClick]
    CLICK -->|SettingType::Navigation| HANDLER["on_click() - ad es. onWifiSSIDClick()"]
    HANDLER --> SAVE_IDX[salva last_selected_index]
    HANDLER --> DEST{Tipo di destinazione?}
    DEST -->|input_screen| INPUT["inputScreen::create(data)\no show_text_input / show_pin_input"]
    DEST -->|message_box| MSG["messageBoxScreen::show_confirmation(...)"]
    DEST -->|schermata elenco| TRANS["ESP3D_TRANSITION_START\nschermata polling o screen_timeout"]
    INPUT -->|La callback OK viene eseguita| WRITE_NVS[Salva il valore in NVS]
    WRITE_NVS -->|return_screen = settings_list| RETURN["settingsListScreen::create()\nripristina l'indice salvato"]
    MSG -->|La callback Yes viene eseguita| ACTION[Eseguire l'azione di dimentica / cancellazione]
    ACTION --> RETURN
    TRANS --> RETURN
```

### Percorso di lettura / scrittura NVS

```mermaid
flowchart LR
    SLS[settings_list_screen] -->|readByte / readString / readUint32| SETTINGS["ESP3DSettings\nesp3dXsettings"]
    SLS -->|writeByte / writeString / writeUint32| SETTINGS
    SETTINGS -->|Basato su| NVS["ESP-IDF NVS\nArchiviazione flash"]
```

---

## Riepilogo delle condizioni a tempo di compilazione

L'elenco completo degli elementi è subordinato a flag del preprocessor valutati a tempo di compilazione e a controlli sul trasporto valutati al momento della creazione della schermata.

| Elemento delle impostazioni | Guard |
|---|---|
| Timeout dello schermo | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| Estensioni dei file | `!TARGET_IS_GRBLHAL` |
| PIN BT / Passkey BLE | `ESP3D_BT_SERIAL_FEATURE` o `ESP3D_BT_BLE_FEATURE` + corrispondenza con il trasporto attivo |
| Dimentica host BT | `ESP3D_BT_SERIAL_FEATURE` o `ESP3D_BT_BLE_FEATURE` + corrispondenza con il trasporto attivo |
| SSID WiFi / password / dimentica | `ESP3D_WIFI_FEATURE` |
| Indirizzo server / porta | `ESP3D_IP_CNC_CLIENT_FEATURE` |
| Percorso WebSocket | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| Interruttore cambio utensile | `!TARGET_IS_GRBL` |
| Interruttore modalità MPG | `TARGET_IS_GRBLHAL` + trasporto seriale o uart_ext (controllo a runtime) |
| Interruttore scambio RX/TX | trasporto seriale o `ESP3D_UART_EXT_FEATURE` (controllo a runtime) |

---

## Riferimento delle funzioni principali

### `create()`
Punto di ingresso chiamato da `settings_screen` quando l'utente seleziona la sezione Editor delle impostazioni. Azzera tutti i guard di transizione, chiama `initializeSettingItems()`, alloca `ListMenuScreen` con `std::nothrow`, registra la schermata in `UIManager`, associa la callback di pulizia `LV_EVENT_DELETE`, applica la rotazione e ripristina l'indice di selezione salvato in precedenza. Protetto dalla doppia istanziazione tramite un controllo di esistenza esplicito che genera `std::runtime_error`.

### `initializeSettingItems()`
Svuota e ricostruisce il vettore `setting_items_` di livello file in ordine di dipendenza. Tutti gli elementi condizionali vengono valutati qui in base ai flag a tempo di compilazione e al trasporto attivo a runtime. L'intero corpo è racchiuso in `try/catch(std::exception)` per catturare `std::bad_alloc` su un heap frammentato — un elenco parziale è preferibile a un reset della scheda.

### `displaySettingItem(container, item, screen_instance, user_data)`
Callback di visualizzazione LVGL invocata da `ListMenuComponent` per ogni riga visibile durante il rendering o dopo `refresh_visible_items()`.

- **Righe con interruttore**: visualizza il simbolo ✓ (`ESP3D_INDICATOR_SUCCESS_COLOR`) o ✗ (`ESP3D_INDICATOR_ERROR_COLOR`) letto in tempo reale da NVS, seguito dall'etichetta tradotta. Il colore è contrassegnato con `ui_manager.tagListNodeStatusColor()` in modo che `applyListNodeStyle()` lo ripristini correttamente quando la riga perde l'evidenziazione di selezione.
- **Righe di navigazione**: visualizza l'etichetta tradotta; per le voci di jog il segnaposto `%c` della lettera dell'asse viene riempito da `getAxisLetter(axis_index)`.

### `onSettingItemClick(item, screen_instance, user_data)`
Gestore unificato dei click chiamato sia dal percorso di rilascio del pulsante OK sia da un evento di tocco diretto sulla lista:
1. Riproduce il beep dell'elemento attivo.
2. Per gli elementi di **tipo interruttore**: chiama `toggleSetting()`.
3. Per gli elementi di **navigazione**: chiama `on_click()`.

### `toggleSetting(index, label)`
Legge il byte in `index` da NVS, lo inverte, lo riscrive, applica eventuali effetti collaterali specifici dell'elemento, poi chiama `refresh_visible_items()` sul `ListMenuComponent` attivo per ridisegnare solo le righe visibili senza ricreare la schermata.

### `getAxisLetter(axis_idx)`
Risolve la lettera da visualizzare per una riga di asse di jog. Legge `ESP3DValuesIndex::axis_names` dal sistema osservabile; in alternativa usa `jog_axis_configs[axis_idx].axis_letter` quando l'osservabile è vuoto o più corto di `axis_idx`. Questo rende la denominazione UVW di grblHAL trasparente in tutta l'interfaccia delle impostazioni.

### `openJogStepsEditor(axis_idx)` / `openJogFeedrateEditor(axis_idx)`
Helper generici usati dalle sei callback di click per asse (`onXStepsClick`, …, `onCFeedrateClick`). Salvano `last_selected_index`, leggono il valore NVS corrente in un buffer sullo stack, poi costruiscono e passano una struct `InputScreenData` a `inputScreen::create()`, codificando l'indice dell'asse come `user_data` (tramite `reinterpret_cast<intptr_t>`) per la callback di salvataggio.

### `cleanup_timer_cb` / `transition_timer_cb`
Transizione differita a due stadi standard usata in tutto il livello dell'interfaccia CNC. `cleanup_timer_cb` chiama `prepareForDestruction()` per disabilitare l'input e fermare gli aggiornamenti LVGL sulla schermata in uscita; `transition_timer_cb` chiama quindi `createScreen(next_screen_target)`. Vedi [Screen Transitions Architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) per il pattern completo.

### `onScreenDestroy(e)`
Gestore `LV_EVENT_DELETE` associato all'oggetto schermata LVGL. Chiama `prepareForDestruction()` come misura di sicurezza se il percorso di transizione normale non l'ha già fatto, poi chiama `ui_manager.unregisterScreen()` ed elimina l'oggetto C++ `ListMenuScreen`.

---

## Sottoprocesso di autenticazione della rete

Quando il trasporto attivo è BT Serial o BT BLE, `onNetworkAuthClick()` legge il trasporto attivo da `esp3dCommands.getOutputClient()` e invia l'elaborazione al gestore appropriato:

```mermaid
flowchart TD
    AUTH[onNetworkAuthClick]
    AUTH --> DETECT{Trasporto attivo?}
    DETECT -->|BT Serial| BTPIN["handleBTSerialPIN()\nshow_pin_input - 4 cifre\nallow_empty = true"]
    DETECT -->|BT BLE| BTBLE["handleBTBLEPasskey()\nshow_pin_input - 6 cifre\npredefinito 123456"]
    DETECT -->|Seriale / altro| NOOP[Nessuna autenticazione disponibile - solo un avviso nel log]
    BTPIN -->|All'OK| SAVE_PIN["writeString esp3d_btserial_pin\nbtSerialClient.clearBondedDevices()"]
    BTBLE -->|All'OK| SAVE_PASS["writeString esp3d_btble_passkey\nbtBleClient.clearBondedDevices()"]
```

`onForgetBTHostClick()` mostra una conferma `message_box_screen`. In caso di **Yes** il gestore:
1. Chiama `disconnect()` sul client BT attivo.
2. Chiama `clearTargetDevice()` e `clearBondedDevices()`.
3. Scrive una stringa vuota nella chiave NVS PIN/Passkey.

---

## Vincoli di threading LVGL

Questa schermata viene eseguita interamente sul **Core 1** (il task LVGL). Tutte le callback (`displaySettingItem`, `onSettingItemClick`, `toggleSetting`, `onScreenDestroy`, callback dei timer) vengono invocate dal contesto del task LVGL e non devono bloccarsi.

Vincoli principali rispettati da questo modulo:

- Le letture/scritture NVS nelle callback sono sincrone ma brevi: nel percorso di visualizzazione per frame non viene eseguita alcuna operazione che impegna notevolmente la heap.
- L'allocazione di `std::vector` in `initializeSettingItems()` avviene una sola volta alla creazione della schermata, non a ogni frame di rendering.
- `refresh_visible_items()` ridisegna solo gli oggetti LVGL visibili, evitando una ricostruzione completa dell'elenco e minimizzando il carico sulla GPU.
- I timer di transizione differiscono il cambio di schermata fuori dallo stack di callback degli eventi LVGL usando `lv_timer_create`, evitando eliminazioni rientranti.

Per il modello di threading LVGL generale e le regole di sicurezza consulta [CLAUDE.md — LVGL Constraints](https://github.com/luc-github/ESP3D-X/blob/main/CLAUDE.md).

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [settings_settings_screen](settings_settings_screen.md) | Schermata principale; raggiunge questa schermata tramite la sezione del menu circolare "Settings Editor" |
| [ui_components — ListMenuScreen](ui_components.md) | Classe base che fornisce l'interfaccia a elenco scorrevole e la barra di pulsanti virtuali |
| [modal_dialog_screens — input_screen](modal_dialog_screens.md) | Usata per tutte le finestre di dialogo di input di testo / numerico / PIN / elenco avviate da questa schermata |
| [modal_dialog_screens — message_box_screen](modal_dialog_screens.md) | Usata per le finestre di conferma Forget WiFi e Forget BT Host |
| [settings_selection_screens — polling_screen](settings_selection_screens.md) | Sottoschermata per la selezione dell'intervallo di polling |
| [settings_selection_screens — screen_timeout_screen](settings_selection_screens.md) | Sottoschermata per la selezione del timeout di retroilluminazione dello schermo |
| [macro_system](macro_system.md) | `macroManager::loadFromFile()` e `clearAllMacros()` chiamati all'attivazione di Macros |
| [esp3d_core — ESP3DSettings](esp3d_core.md) | Backend di lettura/scrittura NVS per tutte le impostazioni persistite |
| [values — ESP3DValues](values.md) | Osservabile `axis_names` letto da `getAxisLetter()` per la risoluzione dinamica della lettera dell'asse |
| [translations](translations.md) | `esp3dTranslationService.translate()` per tutte le etichette visualizzate e i titoli di jog formattati |
| [screens_architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Ciclo di vita generale delle schermate, modelli di transizione sicuri e modello a timer a due stadi |


## Documenti di progettazione (repository)

- [settings_list_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/settings_list_screen.md)
- [settings_list_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/settings_list_screen.md)
