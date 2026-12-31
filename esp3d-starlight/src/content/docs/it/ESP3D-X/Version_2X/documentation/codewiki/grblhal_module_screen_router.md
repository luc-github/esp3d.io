---
title: "Modulo grblHAL — Router delle schermate"
---

# Modulo grblHAL — Router delle schermate

Il **router delle schermate di grblHAL** è il punto di ingresso unico per creare ogni schermata dell'interfaccia nella variante del firmware grblHAL. Implementa il pattern *Factory*: chi lo chiama fornisce un valore dell'enum `ESP3DScreenType` e il router delega alla funzione `create()` del namespace di schermata corretto. Tutte le protezioni di compilazione condizionale che controllano le schermate delle funzionalità opzionali (Bluetooth, Wi-Fi, scansione del server, luminosità, aggiornamento OTA) si trovano qui: nessun altro codice deve sapere quali tipi di schermata sono effettivamente compilati.

---

## Indice

1. [Panoramica del modulo](#1-panoramica-del-modulo)
2. [Posizione nell'architettura](#2-posizione-nellarchitettura)
3. [Riferimento dei componenti](#3-riferimento-dei-componenti)
4. [Catalogo dei tipi di schermata](#4-catalogo-dei-tipi-di-schermata)
5. [Flusso di dispatch](#5-flusso-di-dispatch)
6. [Schermate con funzionalità opzionali](#6-schermate-controllate-dai-flag-di-funzionalità)
7. [Relazione con il router delle schermate di grbl](#7-relazione-con-il-grbl-screen-router)
8. [Diagramma del flusso di dati](#8-diagramma-del-flusso-di-dati)
9. [Dipendenze](#9-dipendenze)
10. [Regole di progettazione e vincoli](#10-regole-di-progettazione-e-vincoli)

---

## 1. Panoramica del modulo

| Proprietà | Valore |
|---|---|
| **File sorgente** | `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` |
| **Intestazione** | `main/display/cnc/grblhal/screens/esp3d_screen_type.h` |
| **API pubblica** | `void createScreen(ESP3DScreenType screen_type)` |
| **Destinazione CNC** | grblHAL |
| **Thread LVGL** | Core 1 — deve essere chiamata solo dal task LVGL |

L'intero comportamento del router a runtime è un'unica istruzione `switch` sull'enum `ESP3DScreenType`. Ogni `case` chiama la funzione `create()` del namespace corrispondente e termina. Nessun stato della schermata viene mantenuto all'interno del router stesso.

---

## 2. Posizione nell'architettura

Il router si trova al confine tra il **UI Framework** (UIManager, ciclo di vita delle schermate) e le **implementazioni di schermata specifiche di grblHAL**.

```mermaid
flowchart TD
    A[UIManager\nesp3d_ui.h] -->|"createScreen()"| B[Router delle schermate grblHAL\nesp3d_screen_type.cpp]

    B --> C[Schermate comuni\nscreens/]
    B --> D[Schermate condivise CNC\ncnc/screens/]
    B --> E[Schermate specifiche per grblHAL\ncnc/grblhal/screens/]

    C --> C1[splash / main / settings\nlanguages / baudrate\npolling / update …]
    D --> D1[status / gc_state / jog / macros\nfirmware_status / settings_list\ninformation]
    E --> E1[change_tool\nprobe\nfiles]

    style B fill:#2d6a9f,color:#fff
```

> **Vedi anche**
> - [grblhal_module_connection_status.md](grblhal_module_connection_status.md) — componente schermata `connection_status` collegato qui
> - [grblhal_module_change_tool.md](grblhal_module_change_tool.md) — schermata `change_tool`
> - [grblhal_module_files.md](grblhal_module_files.md) — schermata `files`
> - [grblhal_module_probe.md](grblhal_module_probe.md) — schermata `probe`
> - [grbl_module_screen_router.md](grbl_module_screen_router.md) — controparte grbl (strutturalmente identica)

---

## 3. Riferimento dei componenti

### Enum `ESP3DScreenType` (`esp3d_screen_type.h`)

Una enum class basata su `uint8_t` che nomina ogni schermata possibile del sistema. Sia i router grblHAL che quelli grbl condividono questa stessa enum; ogni router compila solo i rami `case` le cui feature flag sono attive.

```cpp
enum class ESP3DScreenType : uint8_t {
    none = 0,
    splash, main, settings, information, languages,
#if (ESP3D_BT_SERIAL_FEATURE || ESP3D_BT_BLE_FEATURE)
    scan_bt,
#endif
    baudrate, change_tool, probe, macros, files, jog, status, gc_state,
    output_selection, message_box, polling, screen_timeout,
    input, range_editor, settings_list, firmware_status, connection_status,
#if ESP3D_WIFI_FEATURE
    wifi_scan,
#endif
#if ESP3D_IP_CNC_CLIENT_FEATURE
    server_scan,
#endif
#if ESP3D_UPDATE_FEATURE
    update,
#endif
    empty
};
```

### `ComponentType` enum (`esp3d_screen_type.h`)

Elenca i sotto-componenti riutilizzabili registrati in `UIManager`. Viene usato in tutto il sistema delle schermate ma **non** gestito dal router stesso.

```cpp
enum class ComponentType : uint8_t {
    none = 0,
    generic_screen, circular_menu_screen, virtual_buttons,
    circular_menu, list_menu, list_menu_screen,
    connection_status, firmware_status, message_box, panel
};
```

### `createScreen(ESP3DScreenType screen_type)` (`esp3d_screen_type.cpp`)

L'unica funzione pubblica di questo modulo.

| Aspetto | Dettaglio |
|---|---|
| **Firma** | `void createScreen(ESP3DScreenType screen_type)` |
| **Thread** | Deve essere chiamata nel thread del task LVGL (Core 1) |
| **Effetti collaterali** | Chiama il `create()` di uno namespace di schermata, che alloca gli oggetti LVGL |
| **Percorso di errore** | Valore enum sconosciuto → `esp3d_log_e()` + fallback a `mainScreen::create()` |
| **Log** | All'ingresso: `esp3d_log("Creating screen of type: %s", SCREEN_STR(screen_type))` |

**Caso speciale `connection_status`** — è l'unico `case` che passa una struct di configurazione a `create()`:

```cpp
case ESP3DScreenType::connection_status: {
    connectionStatusScreen::ConnectionStatusScreenConfig cfg;
    cfg.return_screen = ESP3DScreenType::settings;
    connectionStatusScreen::create(cfg);
    break;
}
```

Il valore di ritorno è fisso su `settings` per questa variante del firmware.

### Macro `SCREEN_STR(index)` (`esp3d_screen_type.h`)

Helper di compilazione che converte un valore `ESP3DScreenType` in una stringa leggibile per il logging. Definita solo quando `ESP3D_LOG` è abilitato.

---

## 4. Catalogo dei tipi di schermata

La tabella seguente elenca ogni `case` gestito dal router grblHAL, il namespace che chiama e il modulo sorgente che possiede l'implementazione della schermata.

| `ESP3DScreenType` | Namespace chiamato | Modulo proprietario / doc |
|---|---|---|
| `splash` | `splashScreen` | [common_screens](grblhal_module.md) |
| `main` | `mainScreen` | [cnc_shared / navigation_screens](grblhal_module.md) |
| `settings` | `settingsScreen` | [cnc_shared / settings](grblhal_module.md) |
| `settings_list` | `settingsListScreen` | [cnc_shared / settings](grblhal_module.md) |
| `information` | `informationScreen` | [cnc_shared / navigation_screens](grblhal_module.md) |
| `languages` | `languagesScreen` | [common_screens](grblhal_module.md) |
| `baudrate` | `baudrateScreen` | [common_screens](grblhal_module.md) |
| `polling` | `pollingScreen` | [common_screens](grblhal_module.md) |
| `status` | `statusScreen` | [cnc_shared / status_screen](grblhal_module.md) |
| `jog` | `jogScreen` | [cnc_shared / jog_screen](grblhal_module.md) |
| `macros` | `macrosScreen` | [cnc_shared / macro_system](grblhal_module.md) |
| `change_tool` | `changeToolScreen` | [grblhal_module_change_tool.md](grblhal_module_change_tool.md) |
| `probe` | `probeScreen` | [grblhal_module_probe.md](grblhal_module_probe.md) |
| `files` | `filesScreen` | [grblhal_module_files.md](grblhal_module_files.md) |
| `connection_status` | `connectionStatusScreen` | [grblhal_module_connection_status.md](grblhal_module_connection_status.md) |
| `output_selection` *(opzionale)* | `outputSelectionScreen` | [common_screens](grblhal_module.md) |
| `scan_bt` *(opzionale)* | `scanBTScreen` | [common_screens](grblhal_module.md) |
| `wifi_scan` *(opzionale)* | `wifiScanScreen` | [common_screens](grblhal_module.md) |
| `server_scan` *(opzionale)* | `serverScanScreen` | [common_screens](grblhal_module.md) |
| `screen_timeout` *(opzionale)* | `screenTimeoutScreen` | [common_screens](grblhal_module.md) |
| `update` *(opzionale)* | `updateScreen` | [common_screens](grblhal_module.md) |

> **Non instradate qui:** `none`, `message_box`, `input`, `firmware_status`, `empty`
> Questi tipi di schermata sono gestiti direttamente dalle schermate proprietarie (overlay modali, componenti inline) e non vengono mai richiesti tramite `createScreen()`.

---

## 5. Flusso di dispatch

```mermaid
flowchart TD
    CALLER["Caller\n(UIManager / screen transition)"]
    ENTRY["createScreen(screen_type)"]
    LOG["esp3d_log(SCREEN_STR)"]
    SWITCH{switch\nscreen_type}

    CALLER -->|ESP3DScreenType| ENTRY
    ENTRY --> LOG --> SWITCH

    SWITCH -->|main| S_MAIN["mainScreen::create()"]
    SWITCH -->|settings| S_SET["settingsScreen::create()"]
    SWITCH -->|settings_list| S_SETL["settingsListScreen::create()"]
    SWITCH -->|information| S_INFO["informationScreen::create()"]
    SWITCH -->|languages| S_LANG["languagesScreen::create()"]
    SWITCH -->|baud rate| S_BAUD["baudrateScreen::create()"]
    SWITCH -->|polling| S_POLL["pollingScreen::create()"]
    SWITCH -->|stato| S_STAT["statusScreen::create()"]
    SWITCH -->|jog| S_JOG["jogScreen::create()"]
    SWITCH -->|macro| S_MAC["macrosScreen::create()"]
    SWITCH -->|cambia utensile| S_CT["changeToolScreen::create()"]
    SWITCH -->|probe| S_PRB["probeScreen::create()"]
    SWITCH -->|files| S_FIL["filesScreen::create()"]
    SWITCH -->|splash| S_SPL["splashScreen::create()"]
    SWITCH -->|connection_status| S_CONN["connectionStatusScreen::create(cfg)\ncfg.return_screen = settings"]
    SWITCH -->|"schermate opzionali\n(BT/WiFi/IP/OTA/Luminosità)"| S_OPT["optional screen::create()"]
    SWITCH -->|default| S_DEF["esp3d_log_e + mainScreen::create()"]

    style S_CONN fill:#4a8,color:#fff
    style S_DEF fill:#a44,color:#fff
    style S_OPT fill:#886,color:#fff
```

---

## 6. Schermate controllate dai flag di funzionalità

Diverse schermate sono compilate condizionalmente in base ai flag di funzionalità definiti in fase di build. Il router usa gli stessi flag per includere o escludere i relativi rami `case`.

```mermaid
flowchart LR
    subgraph "Sempre compilato"
        A1[main / settings / status]
        A2[jog / probe / files]
        A3[macros / change_tool]
        A4[splash / information / languages]
        A5[baudrate / polling / settings_list]
        A6[connection_status]
    end

    subgraph "ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE"
        B1[scan_bt]
    end

    subgraph "BT or WiFi or UART_EXT"
        B2[output_selection]
    end

    subgraph "ESP3D_WIFI_FEATURE"
        C1[wifi_scan]
    end

    subgraph "ESP3D_IP_CNC_CLIENT_FEATURE"
        D1[server_scan]
    end

    subgraph "ESP3D_BRIGHTNESS_CONTROL_FEATURE"
        E1[screen_timeout]
    end

    subgraph "ESP3D_UPDATE_FEATURE"
        F1[update]
    end
```

La schermata `output_selection` è inclusa quando **uno qualsiasi** dei seguenti flag è impostato:
- `ESP3D_BT_SERIAL_FEATURE`
- `ESP3D_BT_BLE_FEATURE`
- `ESP3D_WIFI_FEATURE`
- `ESP3D_UART_EXT_FEATURE`

> **Nota sulla memoria:** su ESP32 con Bluetooth attivo, l'heap disponibile può scendere a ~10 KB. I flag di funzionalità che disattivano i servizi non utilizzati riducono sia le dimensioni del binario sia l'occupazione dell'heap a runtime. Vedi [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## 7. Relazione con il grbl Screen Router

I router grblHAL e grbl sono strutturalmente identici. Condividono:
- La stessa enum `ESP3DScreenType` e la enum `ComponentType` (definite in `esp3d_screen_type.h`)
- La stessa lista dei tipi di schermata dispatchati
- Le stesse guardie di compilazione delle funzionalità

Differiscono solo nei **namespace di implementazione delle schermate** che dichiarano in anticipo e chiamano:

| Schermata | Chiamate del router grbl | Chiamate del router grblHAL |
|---|---|---|
| `change_tool` | `grbl/screens/change_tool_screen.cpp` | `grblhal/screens/change_tool_screen.cpp` |
| `probe` | `grbl/screens/probe_screen.cpp` | `grblhal/screens/probe_screen.cpp` |
| `files` | `grbl/screens/files_screen.cpp` | `grblhal/screens/files_screen.cpp` |

Tutte le altre schermate (comuni + condivise con CNC) risolvono alle stesse unità di traduzione `.cpp` fisiche per entrambi i router.

Vedi [grbl_module_screen_router.md](grbl_module_screen_router.md) per la variante grbl.

---

## 8. Diagramma del flusso di dati

Questo diagramma mostra il ciclo di vita di una richiesta di transizione di schermata, dal momento in cui viene generato un evento dell'interfaccia fino alla creazione dell'oggetto LVGL.

```mermaid
sequenceDiagram
    participant Screen as Schermata attiva<br/>(ad es. mainScreen)
    participant UIManager
    participant Router as createScreen()<br/>grblHAL router
    participant Target as Schermata di destinazione<br/>namespace::create()
    participant LVGL as LVGL<br/>(Core 1)

    Screen->>UIManager: richiedi transizione (ESP3DScreenType)
    UIManager->>UIManager: pianifica transizione basata su timer
    note over UIManager: Pattern timer sicuro - non<br/>distruggere mai gli oggetti nella callback di evento
    UIManager->>Router: createScreen(screen_type)
    Router->>Router: log + switch(screen_type)
    Router->>Target: create()
    Target->>LVGL: lv_obj_create() + layout
    Target->>UIManager: registerScreen(type, lv_obj)
    LVGL-->>Target: handle dell'oggetto
    Target-->>Router: (restituisce)
    Router-->>UIManager: (restituisce)
```

> **Vincolo sui thread di LVGL:** `createScreen()` **deve** essere chiamata dal task LVGL (Core 1). Gli oggetti schermata non devono mai essere creati o distrutti dalle ISR, dai task FreeRTOS sul Core 0 o all'interno delle callback di evento LVGL. Usa `lv_timer_create()` per le transizioni rinviate.
> Vedi [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) per il pattern del timer di transizione.

---

## 9. Dipendenze

### Include diretti

| Intestazione | Scopo |
|---|---|
| `esp3d_screen_type.h` | enum `ESP3DScreenType`, macro `SCREEN_STR`, dichiarazione di `createScreen` |
| `esp3d_log.h` | macro di logging `esp3d_log()` / `esp3d_log_e()` |
| `screens/connection_status_screen.h` | struct `ConnectionStatusScreenConfig` (l'unica inclusione diretta di un'intestazione oltre all'intestazione del modulo stesso) |

### Namespace con dichiarazione anticipata

Il router utilizza dichiarazioni anticipate di namespace C++ — senza inclusioni di intestazioni aggiuntive — per mantenere l'accoppiamento al minimo. Ogni namespace viene risolta in fase di linking nell'unità di traduzione `.cpp` della schermata corrispondente.

```mermaid
graph LR
    R[grblHAL Screen Router] -- "dichiarazione anticipata" --> NS1[mainScreen]
    R -- "dichiarazione anticipata" --> NS2[settingsScreen\nsettingsListScreen]
    R -- "dichiarazione anticipata" --> NS3[statusScreen]
    R -- "dichiarazione anticipata" --> NS4[jogScreen]
    R -- "dichiarazione anticipata" --> NS5["changeToolScreen\n★ grblHAL-specific"]
    R -- "dichiarazione anticipata" --> NS6["probeScreen\n★ grblHAL-specific"]
    R -- "dichiarazione anticipata" --> NS7["filesScreen\n★ specifico per grblHAL"]
    R -- "dichiarazione anticipata" --> NS8[macrosScreen]
    R -- "dichiarazione anticipata" --> NS9["languagesScreen / baudrateScreen\npollingScreen / splashScreen\ninformationScreen / …"]

    style NS5 fill:#2d6a9f,color:#fff
    style NS6 fill:#2d6a9f,color:#fff
    style NS7 fill:#2d6a9f,color:#fff
```

### Dipendenze di runtime (tramite UIManager)

Il router stesso non interagisce direttamente con `UIManager`. Le funzioni `create()` che invoca chiamano internamente `UIManager::registerScreen()`. Vedi la documentazione di `UIManager` nel [modulo ui_core](grblhal_module.md).

---

## 10. Regole di progettazione e vincoli

### Aggiungere una nuova schermata al router grblHAL

1. **Definisci il valore dell'enum** in `ESP3DScreenType` in `esp3d_screen_type.h`. Replica la modifica nell'array di debug `screen_type_names[]` (stesso file, dentro `#if ESP3D_LOG`).
2. **Aggiungi una dichiarazione anticipata** in `esp3d_screen_type.cpp`:
   ```cpp
   namespace myNewScreen {
       void create();
   }
   ```
3. **Aggiungi un `case`** in `createScreen()`:
   ```cpp
   case ESP3DScreenType::my_new_screen:
       myNewScreen::create();
       break;
   ```
4. **Avvolgere in un feature guard** se la schermata è facoltativa:
   ```cpp
   #if YOUR_FEATURE_FLAG
   case ESP3DScreenType::my_new_screen:
       myNewScreen::create();
       break;
   #endif
   ```
5. **Implementare `myNewScreen::create()`** seguendo i pattern per il timer di transizione e il ciclo di vita LVGL documentati in [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

### Invarianti

| Regola | Motivazione |
|---|---|
| `createScreen()` si limita a chiamare e restituire | Il router non mantiene alcuno stato; tutto lo stato della schermata risiede nell'unità di traduzione della schermata stessa |
| Ogni `case` deve avere `break` | Il fall-through invocherebbe due funzioni `create()` in sequenza, producendo oggetti LVGL duplicati |
| I tipi sconosciuti ricadono su `main` con un log di errore | Previene uno schermo vuoto con valori enum inattesi |
| `connection_status` ritorna sempre a `settings` | Politica della variante grblHAL applicata a livello di router; anche il router grbl ha lo stesso hard-code |
| Tutte le chiamate `create()` avvengono sul Core 1 | LVGL è single-threaded; l'accesso dal Core 0 causa data race e fallimenti di asserzione |
| Tutte le condizioni usano le graffe `{}` | Le macro di log (`esp3d_log`) si espandono in nulla in produzione; un `if (cond) esp3d_log(...)` senza graffe diventa `if (cond) ;` — flusso di controllo spezzato |

### Riepilogo dei vincoli LVGL

- Non chiamare mai `createScreen()` direttamente da una callback di evento LVGL.
- Pianificare sempre la navigazione con `lv_timer_create()` + `lv_timer_set_repeat_count(t, 1)`.
- Usare `lv_obj_del_async()` (non `lv_obj_del()`) quando si elimina una schermata dal contesto di un evento.
- Applicare il rilevamento delle modifiche prima delle chiamate `lv_obj_*` per evitare ridisegni non necessari.

> Regole complete di transizione: [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
> Panoramica dell'architettura delle schermate: [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
> Guida al logging: [`docs/guides/esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
