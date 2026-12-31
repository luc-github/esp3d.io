---
title: "Aggiunta di valori in tempo reale"
---

# Aggiunta di valori in tempo reale
File sorgente rilevanti

- [main/display/cnc/esp3d_system_translations_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/esp3d_system_translations_defs.inc)
- [main/display/cnc/screens/firmware_status_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp)
- [main/display/cnc/screens/main_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp)
- [main/display/cnc/screens/settings_list_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/settings_list_screen.cpp)
- [main/display/esp3d_translations_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_defs.inc)
- [main/display/screens/polling_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/polling_screen.cpp)
- [main/display/screens/screen_timeout_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/screen_timeout_screen.cpp)
- [main/display/screens/update_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp)
- [main/target/cnc/esp3d_system_values_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc)
- [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h)

Questa pagina spiega come estendere il sistema pub/sub ESP3DValues per aggiungere nuovi flussi di dati in tempo reale che si propagano dal gestore G-code o dai moduli di rete alle schermate dell'interfaccia. Questo è essenziale per visualizzare nuove informazioni del firmware, stati della macchina o dati dei sensori nell'interfaccia della pulsantiera.

---

## Architettura del sistema

Il sistema `ESP3DValues` fornisce un'architettura pub/sub centralizzata per distribuire dati in tempo reale da vari servizi a più componenti dell'interfaccia, senza accoppiamento stretto. L'istanza singleton `esp3dXValues` gestisce tutti gli stati globali. I dati entrano tipicamente nel sistema tramite `set_value()` ed escono tramite notifiche callback verso i sottoscrittori.

### Diagramma del flusso di dati

Titolo: "Flusso di propagazione dei valori in tempo reale"

```mermaid
flowchart LR
    subgraph subGraph4 ["Sottoscrittori (Schermate)"]
        UPDATE_SCR["update_screen.cpp onUpdateValueChange"]
        FW_STATUS_SCR["firmware_status_screen.cpp onFirmwareStatusUpdate"]
        FW_COMP["FirmwareStatusComponent static_on_status_update"]
        MAIN_SCR["main_screen.cpp onConnectionStatusUpdate"]
    end
    subgraph subGraph3 ["API di sottoscrizione"]
        SUBSCRIBE["subscribe(index, callback)"]
        UNSUBSCRIBE["unsubscribe(index, callback)"]
        GET_VALUE["get_value(index)"]
    end
    subgraph subGraph2 ["API di pubblicazione"]
        SET_VALUE["set_value(index, value, action)"]
        NOTIFY["Notifica a tutti i sottoscrittori"]
    end
    subgraph subGraph1 ["Core ESP3DValues"]
        VALUES_MGR["esp3dXValues (istanza globale)"]
        INDEX_ENUM["ESP3DValuesIndex (enum)"]
        STORAGE["Archiviazione dei valori (_buffer_pool)"]
        SUBSCRIBERS["Registro delle sottoscrizioni (_subscriber_pool)"]
    end
    subgraph subGraph0 ["Sorgenti di dati"]
        GCODE_HANDLER["ESP3DGCodeHandlerService processStatus()"]
        NETWORK["ESP3DWebsocketClient onWebsocketEvent()"]
        UPDATE["update_screen.cpp updateCallbackWithDisplay()"]
    end
    GCODE_HANDLER --> SET_VALUE
    NETWORK --> SET_VALUE
    UPDATE --> SET_VALUE
    SET_VALUE --> VALUES_MGR
    VALUES_MGR --> STORAGE
    VALUES_MGR --> NOTIFY
    NOTIFY --> SUBSCRIBERS
    SUBSCRIBE --> SUBSCRIBERS
    UNSUBSCRIBE --> SUBSCRIBERS
    GET_VALUE --> STORAGE
    SUBSCRIBERS --> UPDATE_SCR
    SUBSCRIBERS --> FW_STATUS_SCR
    SUBSCRIBERS --> FW_COMP
    SUBSCRIBERS --> MAIN_SCR
```

Sources:

- utilizzo di `set_value` in update: [main/display/screens/update_screen.cpp#58-71](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L58-L71)
- utilizzo di `subscribe` in main: [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- utilizzo di `subscribe` nella schermata di stato: [main/display/cnc/screens/firmware_status_screen.cpp#76-84](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L84)

---

## Definizione dell'indice dei valori

Tutti i valori in tempo reale sono identificati dall'enum `ESP3DValuesIndex`. Questo sistema utilizza un pattern X-Macro per mantenere la coerenza tra l'enumerazione e le definizioni statiche memorizzate in RAM/Flash.

### File principali per le definizioni

1. `esp3d_system_values_defs.inc`: contiene i valori di sistema, incluse le stringhe di posizione (`position_wx`), gli override e i dati di gestione dei lavori [main/target/cnc/esp3d_system_values_defs.inc#1-110](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L1-L110)
2. `esp3d_target_values_defs.inc`: contiene i valori specifici del firmware definiti per target (ad esempio FluidNC rispetto a grblHAL).
3. `esp3d_values.h`: dichiara dinamicamente l'enumerazione `ESP3DValuesIndex` utilizzando i file di inclusione indicati sopra.

### Categorie di valori comuni

| Indice | Scopo | Esempio di sottoscrizione |
| --- | --- | --- |
| `server_status` | Stato della connessione: 'C' (connesso), 'T' (connessione in corso), '?' (disconnesso) | `onConnectionStatusUpdate` in `main_screen.cpp`[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85) |
| `firmware_status` | Stato della macchina (Idle, Run, Hold, Alarm) | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86) |
| `message_history` | Buffer per i messaggi MSG:ERR o MSG:INFO | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) |
| `update_progress` | Percentuale di avanzamento del flash (0-100) | `update_screen.cpp`[main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149) |

Sources:

- Contenuto di `esp3d_system_values_defs.inc`: [main/target/cnc/esp3d_system_values_defs.inc#18-105](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L18-L105)
- Gestione dello stato della connessione: [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- Gestione dell'avanzamento dell'aggiornamento: [main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149)

---

## Aggiunta di un nuovo indice di valore

Per aggiungere un nuovo valore in tempo reale, segui questi passaggi:

### 1. Aggiorna l'include delle definizioni

Aggiungi il nuovo valore a `esp3d_system_values_defs.inc` usando la macro `ESP3D_VAL_DEF`. Devi specificare la dimensione del buffer (in byte) necessaria per contenere la rappresentazione testuale del valore.

```
// Format: ESP3D_VAL_DEF(name, type, size, initial_value)
ESP3D_VAL_DEF(probe_result, string_t, 32, "0.000")
```

*Riferimento alle definizioni attuali:*[main/target/cnc/esp3d_system_values_defs.inc#102-106](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L102-L106)

### 2. Pubblicazione del valore

Usa il metodo `set_value` sull'istanza globale `esp3dXValues`.

Esempio da `update_screen.cpp`: il servizio di aggiornamento richiama l'interfaccia, che propagge l'avanzamento al sistema globale dei valori: [main/display/screens/update_screen.cpp#62-63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L62-L63)

```
esp3dXValues.set_value(ESP3DValuesIndex::update_progress, 
                        std::to_string(percent).c_str());
```

---

## Sottoscrizione ai valori nelle schermate

Le schermate e i componenti dell'interfaccia sottoscrivono gli aggiornamenti dei valori per reagire in tempo reale.

### Mappatura delle entità del codice: ciclo di vita della sottoscrizione

Titolo: "Ciclo di vita della sottoscrizione in GenericScreen"

```mermaid
sequenceDiagram
    participant SCR as firmwareStatusScreen
    participant VAL as esp3dXValues
    participant LVGL as lv_label_t
    Note over SCR: Creazione della schermata
    SCR->>VAL: subscribe(ESP3DValuesIndex::firmware_status | onFirmwareStatusUpdate)
    VAL-->>SCR: return true (registrato)
    Note over SCR: L'handler riceve lo Status
    VAL->>SCR: onFirmwareStatusUpdate(index | value | Update)
    SCR->>LVGL: lv_label_set_text(title_label_ | value)
    Note over SCR: Distruzione della schermata
    SCR->>VAL: unsubscribe(ESP3DValuesIndex::firmware_status | onFirmwareStatusUpdate)
    VAL-->>SCR: return true (rimosso)
```

Sources:

- Sottoscrizione della schermata di stato: [main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86)
- Sottoscrizione della schermata principale: [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)

### Pattern di implementazione

1. Definisci una callback: la firma della callback deve essere `bool(ESP3DValuesIndex, const char *, ESP3DValuesCbAction)`.
2. Filtra le azioni: verifica sempre che `action == ESP3DValuesCbAction::Update`[main/display/screens/update_screen.cpp#131-133](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L131-L133)
3. Aggiorna gli oggetti LVGL: verifica la validità dell'oggetto con `lv_obj_is_valid()` prima di aggiornare gli elementi dell'interfaccia [main/display/screens/update_screen.cpp#140-141](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L140-L141)
4. Annulla la sottoscrizione: in `prepareForDestruction()`, rimuovi la sottoscrizione per impedire al sistema di chiamare un puntatore a una schermata distrutta.

---

## Pratiche consigliate

| Requisito | Dettaglio di implementazione |
| --- | --- |
| Annullamento della sottoscrizione | Deve essere chiamata in `prepareForDestruction` sia per i valori di sistema sia per quelli di destinazione [main/display/cnc/screens/main_screen.cpp#56-59](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L56-L59) |
| Sincronizzazione iniziale | Dopo la sottoscrizione, la callback non viene eseguita automaticamente. Potrebbe essere necessario chiamare `get_value(index)` per impostare lo stato iniziale dell'interfaccia. |
| Sicurezza dell'heap | Evita logica complessa all'interno della callback; aggiorna solo etichette, stili o icone. |
| Valore di ritorno | Restituisci `true` per mantenere la sottoscrizione. Restituendo `false`, `esp3dXValues` rimuove automaticamente il sottoscrittore. |

Sources:

- Uso della protezione dalla distruzione: [main/display/screens/polling_screen.cpp#103-106](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/polling_screen.cpp#L103-L106)
- Logica del valore di ritorno della callback: [main/display/screens/update_screen.cpp#162](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L162-L162)
- Pattern di aggiornamento dell'interfaccia: [main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86)
