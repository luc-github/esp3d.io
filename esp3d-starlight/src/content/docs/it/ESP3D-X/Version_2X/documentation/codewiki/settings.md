---
title: "Modulo delle impostazioni"
---

# Modulo delle impostazioni

## Introduzione

Il modulo delle impostazioni fornisce l'interfaccia di configurazione completa destinata all'utente della pulsantiera CNC Pibot. È composto da due schermate complementari — una **Settings Screen** radiale e una **Settings List Screen** scorrevole — che insieme espongono ogni parametro configurabile, dall'aspetto dell'interfaccia web ai dettagli del trasporto CNC e alla regolazione dei movimenti jog.

Entrambe le schermate funzionano esclusivamente su LVGL Core 1 e seguono il ciclo di vita standard delle schermate della pulsantiera: `create()` → uso attivo → `prepareForDestruction()` → pulizia automatica LVGL `LV_EVENT_DELETE`. Tutte le modifiche vengono salvate in NVS tramite `ESP3DSettings` (`esp3dXsettings`) e hanno effetto immediato oppure dopo il successivo riavvio, come documentato per ciascuna impostazione.

---

## Panoramica dell'architettura

```mermaid
graph TD
    main_screen["Main Screen\n(main_screen.cpp)"]
    settings["Settings Screen\n(settings_screen.cpp)\nCircularMenuScreen"]
    settings_list["Settings List Screen\n(settings_list_screen.cpp)\nListMenuScreen"]

    %% Sub-screens launched FROM Settings Screen
    languages["Schermata lingue"]
    output_selection["Schermata selezione output"]
    baudrate["Schermata baud rate"]
    wifi_scan["Schermata scansione WiFi"]
    scan_bt["Schermata scansione BT"]
    server_scan["Schermata scansione server"]
    message_box["Message Box Screen\n(confirm dialogs)"]

    %% Sub-screens launched FROM Settings List Screen
    polling["Schermata polling"]
    screen_timeout["Schermata timeout schermata"]
    input_screen["Input Screen\n(testo / numerico / PIN)"]

    main_screen -->|"vai alle impostazioni"| settings
    settings -->|"torna indietro"| main_screen
    settings -->|"sezione Editor impostazioni"| settings_list
    settings -->|"sezione Lingua"| languages
    settings -->|"sezione Selezione output"| output_selection
    settings -->|"Configurazione output (seriale/uart_ext)"| baudrate
    settings -->|"Configurazione output (WiFi socket/ws)"| wifi_scan
    settings -->|"Configurazione output (BT)"| scan_bt
    settings -->|"sezione Scansione server"| server_scan
    settings -->|"Reset / conferma ripristino di fabbrica"| message_box

    settings_list -->|"torna indietro"| settings
    settings_list -->|"Polling"| polling
    settings_list -->|"Timeout schermo"| screen_timeout
    settings_list -->|"Estensione file / SSID WiFi / ecc."| input_screen
    settings_list -->|"Conferma Dimentica WiFi / Dimentica BT"| message_box
```

---

## Relazioni tra i componenti

```mermaid
graph LR
    subgraph Modulo impostazioni
        SS["SettingsScreen\n(classe base)"]
        SLS["SettingsListScreen\n(classe base)"]
    end

    subgraph Framework dell'interfaccia
        CMScreen["CircularMenuScreen\n(classe base)"]
        LMScreen["ListMenuScreen\n(classe base)"]
        CMComp["CircularMenuComponent"]
        VBComp["VirtualButtonsComponent"]
    end

    subgraph Overlay di stato
        ConnStatus["ConnectionStatusComponent"]
        FwStatus["FirmwareStatusComponent"]
    end

    subgraph Servizi principali
        UIManager["UIManager\n(ui_manager)"]
        Settings["ESP3DSettings\n(esp3dXsettings)"]
        Trans["TranslationService"]
        Buzzer["esp3d_sound"]
    end

    SS --> CMScreen
    SS --> ConnStatus
    SS --> FwStatus
    SLS --> LMScreen
    CMScreen --> CMComp
    CMScreen --> VBComp
    SS --> UIManager
    SS --> Settings
    SS --> Trans
    SS --> Buzzer
    SLS --> UIManager
    SLS --> Settings
    SLS --> Trans
```

---

## Ciclo di vita delle schermate

Entrambe le schermate implementano lo stesso pattern di ciclo di vita sicuro in tre fasi utilizzato in tutto il framework dell'interfaccia:

```mermaid
sequenceDiagram
    participant Caller
    participant Screen
    participant LVGL

    Caller->>Screen: create()
    Screen->>LVGL: lv_obj_create() + registrazione componenti
    Screen->>LVGL: lv_obj_add_event_cb(LV_EVENT_DELETE, onScreenDestroy)
    Screen->>UIManager: registerScreen()

    Note over Screen: Uso attivo

    Caller->>Screen: navigateTo(target) tramite ESP3D_TRANSITION_START
    Screen->>Screen: cleanup_timer_cb() viene invocata
    Screen->>Screen: prepareForDestruction()
    Screen->>LVGL: lv_scr_load_anim(next_screen)
    LVGL-->>Screen: LV_EVENT_DELETE viene generato
    Screen->>Screen: onScreenDestroy() - elimina oggetti C++
    Screen->>UIManager: unregisterScreen()
```

---

## Sottomoduli

| Sottomodulo | File | Classe base | Scopo |
|---|---|---|---|
| [Settings Screen](settings_settings_screen.md) | `settings_screen.cpp` | `CircularMenuScreen` | Hub del menu radiale — preferenze dell'interfaccia, tema, routing dell'output |
| [Settings List Screen](settings_settings_list_screen.md) | `settings_list_screen.cpp` | `ListMenuScreen` | Editor a elenco scorrevole — regolazione del jog, credenziali di rete, attivazione/disattivazione delle funzionalità |

---

## Settings Screen — Sintesi ad alto livello

La **Settings Screen** (namespace `settingsScreen`) è il punto di accesso principale dalla schermata principale. Presenta un `CircularMenuScreen` (menu radiale di icone) le cui sezioni sono compilate condizionalmente in base alle funzionalità della build.

### Sezioni del menu (condizionali a tempo di compilazione)

| Sezione | Feature Guard | Azione |
|---|---|---|
| Lock UI | — | Alterna la visibilità del pulsante di blocco della pulsantiera |
| Sound | `ESP3D_BUZZER_FEATURE` | Attiva/disattiva il buzzer |
| Rotation | `ESP3D_DYNAMIC_ROTATION_FEATURE` | L'encoder regola l'orientamento dello schermo (0°/90°/180°/270°) |
| Backlight | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | L'encoder regola la luminosità 0–100% |
| Language | — | Naviga verso la schermata delle lingue |
| Theme | — | L'encoder scorre i temi dell'interfaccia disponibili (anteprima in tempo reale) |
| Reset Settings | — | Conferma → `esp3dXsettings.reset()` → riavvio |
| Factory Reboot | `ESP3D_FACTORY_FEATURE` | Conferma → avvio della partizione di fabbrica → riavvio |
| Settings Editor | — | Naviga verso la Settings List Screen |
| Output Selection | Build con BT/WiFi/UART Ext | Naviga verso la schermata di selezione dell'output |
| Output Configuration | — | Dipendente dal contesto: baud rate / scansione WiFi / scansione BT |
| Server Scan | `ESP3D_IP_CNC_CLIENT_FEATURE` | Naviga verso la schermata di scansione del server |

### Modalità dell'encoder

Il menu circolare supporta tre sotto-modalità speciali dell'encoder oltre alla normale navigazione tra le sezioni:

- `ESP3D_ENCODER_THEME` — scorre i temi; anteprima dei colori in tempo reale prima della conferma
- `ESP3D_ENCODER_ROTATION` — ruota `pending_orientation_` in passi di ±90°; confermata o annullata con Back/OK
- `ESP3D_ENCODER_BACKLIGHT` — regola la luminosità in incrementi del 5%; salvata nella NVS alla conferma

Consulta [Settings Screen](settings_settings_screen.md) per i dettagli completi.

---

## Settings List Screen — Sintesi ad alto livello

La **Settings List Screen** (namespace `settingsListScreen`) è una `ListMenuScreen` scorrevole raggiungibile dalla sezione Settings Editor. Espone due categorie di impostazioni:

### Impostazioni di navigazione (aprono una schermata secondaria o una finestra di dialogo)

- Intervallo di polling, timeout della schermata, estensioni dei file
- Credenziali di rete: WiFi SSID / Password / Dimentica, PIN BT / passkey BLE / Dimentica host BT
- Trasporto IP/WebSocket: indirizzo del server, porta del server, percorso WebSocket
- Passi del jog e velocità di avanzamento del jog per asse (X/Y/Z/A/B/C)

### Impostazioni di attivazione (attivate/disattivate direttamente)

- Macro abilitate, Probe abilitato, Tool Change abilitato
- Bypass Safety Focus, modalità MPG (solo grblHAL), Swap RX/TX

La lista preserva la posizione di scorrimento tra le navigazioni tramite `last_selected_index`. I nomi degli asse rispettano la denominazione UVW osservabile di grblHAL `$376` (`axis_names`).

Consulta [Settings List Screen](settings_settings_list_screen.md) per i dettagli completi.

---

## Flusso dei dati

```mermaid
flowchart TD
    NVS[("NVS\n(ESP3DSettings)")]
    User["User Input\n(touch / encoder / buttons)"]

    subgraph Schermata impostazioni
        SS_Read["Read current values\n(buzzer, theme, backlight…)"]
        SS_Write["Write updated values\n(toggle / encoder confirm)"]
    end

    subgraph Schermata elenco impostazioni
        SLS_Read["Read setting values\n(jog steps, WiFi SSID…)"]
        SLS_Write["Write setting values\n(on OK callback)"]
    end

    NVS -->|"load on create"| SS_Read
    NVS -->|"load on create"| SLS_Read
    User --> SS_Read
    User --> SLS_Read
    SS_Write -->|"writeByte / writeString"| NVS
    SLS_Write -->|"writeByte / writeString\n/ writeUint32"| NVS
```

---

## Punti di integrazione

| Sistema | Utilizzato da | Come |
|---|---|---|
| `ESP3DSettings` (`esp3dXsettings`) | Entrambe le schermate | Lettura/scrittura di tutti i valori di configurazione persistenti |
| `UIManager` (`ui_manager`) | Entrambe le schermate | Tema, orientamento, registrazione delle schermate, ancoraggio dell'overlay |
| `ESP3DTranslationService` | Entrambe le schermate | Tutte le etichette tradotte al momento del rendering |
| `esp3d_sound` | Schermata impostazioni | Attivazione del suono + feedback uditivo |
| `ESP3DCommands` | Schermata elenco impostazioni | Rilevamento del tipo di trasporto attivo per gli elementi condizionali |
| `ConnectionStatusComponent` | Schermata impostazioni | Overlay in tempo reale dello stato del trasporto |
| `FirmwareStatusComponent` | Schermata impostazioni | Overlay in tempo reale dello stato del firmware CNC |
| `messageBoxScreen` | Entrambe le schermate | Finestre di conferma (reset, ripristino di fabbrica, dimentica WiFi/BT) |
| `inputScreen` | Schermata elenco impostazioni | Editor di testo/numerici/PIN per credenziali e valori di jog |
| `macroManager` | Schermata elenco impostazioni | Caricamento/svuotamento dell'elenco delle macro quando cambia l'attivazione della macro |

---

## Documentazione correlata

- [UI Framework Core](ui_core.md) — classi di base delle schermate (`CircularMenuScreen`, `ListMenuScreen`)
- [UI Components](ui_components.md) — `CircularMenuComponent`, `VirtualButtonsComponent`, `ListMenuComponent`
- [Common Screens](common_screens.md) — `inputScreen`, `messageBoxScreen`, `languagesScreen`, `baudrateScreen`
- [CNC Shared Screens](cnc_shared.md) — schermate correlate: principale, jog, stato, macro, stato del firmware
- [Core Platform](esp3d_core.md) — `ESP3DSettings`, `ESP3DValues`, `UIManager`
- [docs/architecture/screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — architettura del sistema di schermate
- [docs/architecture/screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — pattern di sicurezza per le transizioni
