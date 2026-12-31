---
title: "Aggiungere nuove impostazioni"
---

# Aggiungere nuove impostazioni
File sorgente di riferimento

- [main/core/commands/esp0.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp0.cpp)
- [main/core/commands/esp100.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp)
- [main/core/commands/esp132.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp)
- [main/core/commands/esp133.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp)
- [main/core/commands/esp281.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp281.cpp)
- [main/core/commands/esp400.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp)
- [main/core/commands/esp950.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp950.cpp)
- [main/core/esp3d_commands.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_commands.cpp)
- [main/core/esp3d_settings.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp)
- [main/core/includes/esp3d_commands.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_commands.h)
- [main/core/includes/esp3d_settings.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h)
- [main/core/includes/esp3d_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc)
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)

Questa guida spiega come aggiungere nuove impostazioni persistenti al firmware del Pibot CNC Pendant utilizzando il sistema di impostazioni basato su X-macro. Le impostazioni vengono memorizzate in NVS (Non-Volatile Storage) e possono essere configurate facoltativamente tramite file INI durante gli aggiornamenti del firmware.

---

## Panoramica del sistema di impostazioni

Il sistema di impostazioni utilizza le X-macro per la generazione del codice a tempo di compilazione, producendo enum con controllo dei tipi, tabelle di metadati e verifiche di convalida a partire da un'unica definizione. Le impostazioni sono suddivise in:

- Impostazioni principali ([main/core/includes/esp3d_settings_defs.inc#43-250](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L43-L250)) - sistema, rete, servizi, interfaccia e autenticazione.
- Impostazioni di destinazione ([main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#21-240](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L21-L240)) - impostazioni specifiche di CNC/firmware come i passi di jog, la configurazione della sonda o il comportamento del cambio utensile.

Tutte le impostazioni sono gestite dalla classe `ESP3DSettings` ([main/core/esp3d_settings.cpp#180-181](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L180-L181)) con persistenza automatica in NVS e versionamento dello schema. L'istanza globale si chiama `esp3dXsettings` ([main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)).

Fonti:[main/core/includes/esp3d_settings.h#107-113](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L107-L113)[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)[main/core/esp3d_settings.cpp#127-130](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L127-L130)

---

## Architettura del pattern X-macro

Il pattern X-macro consente di definire ogni impostazione una sola volta tramite la macro `ESP3D_SET_DEF`, che si espande più volte durante la compilazione per generare diversi artefatti di codice.

### Mappatura da linguaggio naturale a entità del codice (architettura)

Titolo: Mappatura delle entità del sistema di impostazioni

```mermaid
flowchart LR
    subgraph subGraph1 ["Spazio delle entità di codice (Implementazione)"]
        ENUM["ESP3DSettingIndex (Identificatore con tipo sicuro)"]
        DESC["ESP3DSettingDescription (Struct dei metadati)"]
        TABLE["ESP3DSettingsData#91;#93; (Tabella di ricerca)"]
        NVS["nvs_handle (Motore di archiviazione)"]
    end
    subgraph subGraph0 ["Livello di definizione (Spazio del linguaggio naturale)"]
        DEF["Macro ESP3D_SET_DEF (La 'fonte di verità')"]
    end
    DEF --> ENUM
    DEF --> DESC
    DEF --> TABLE
    TABLE --> NVS
```

Sources:[main/core/includes/esp3d_settings.h#102-113](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L102-L113)[main/core/esp3d_settings.cpp#115-125](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L115-L125)[main/core/esp3d_settings.cpp#156-160](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L156-L160)

---

## Passo 1: Definisci la tua impostazione

### Sintassi della definizione dell'impostazione

```
ESP3D_SET_DEF(enum_name,        // Identifier used in code (e.g., esp3d_baud_rate)
              "nvs_key",         // NVS storage key (max 15 chars, e.g., "sys_baud")
              type,              // byte_t, integer_t, string_t, ip_t, float_t
              size,              // Max size (bytes for byte/int, string length)
              "default_value",   // Default as string
              ini_info)          // INI_ENTRY("section", "key") or NO_INI
```

### Esempio: aggiunta di un flag di funzionalità della destinazione

Aggiungilo in [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc):

```
ESP3D_SET_DEF(esp3d_new_feature_enabled,
              "tgt_new_feat",
              byte_t,
              1,
              "1",
              INI_ENTRY("pendant", "New_feature_enabled"))
```

Sources:[main/core/includes/esp3d_settings_defs.inc#34-40](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L34-L40)[main/core/includes/esp3d_settings.h#168-178](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L168-L178)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#39-44](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L39-L44)

---

## Passo 2: Regole e validazione delle chiavi NVS

### Vincoli delle chiavi NVS

| Regola | Requisito | Motivazione |
| --- | --- | --- |
| Lunghezza massima | 15 caratteri | Limite dell'API NVS di ESP-IDF ([main/core/esp3d_settings.cpp#158-159](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L158-L159)) |
| Unicità | Deve essere univoca a livello globale | Previene collisioni di archiviazione |
| Convenzione di denominazione | Usa prefissi | `sys_`, `net_`, `tgt_`, `jog_` ([main/core/includes/esp3d_settings_defs.inc#15](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L15-L15)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#15](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L15-L15)) |

### Validazione a tempo di compilazione

Il sistema valida automaticamente le chiavi NVS a tempo di compilazione tramite `static_assert` all'interno di un namespace anonimo nel file di implementazione ([main/core/esp3d_settings.cpp#157-159](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L157-L159)):

```
#define ESP3D_SET_DEF_VALIDATE(enum_name, nvs_key, type, size, default_val, ini_section, ini_key) \
    static_assert(const_strlen(nvs_key) <= NVS_KEY_MAX_LEN, \
                  "NVS key '" nvs_key "' exceeds 15 character limit");
```

Sources:[main/core/esp3d_settings.cpp#145-174](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L145-L174)[main/core/includes/esp3d_settings_defs.inc#12-16](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L12-L16)

---

## Passo 3: Tipi e dimensioni delle impostazioni

### Riferimento dei tipi ([main/core/includes/esp3d_settings.h#151-162](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L151-L162))

| Tipo | Tipo C | Campo dimensione | Caso d'uso |
| --- | --- | --- | --- |
| `byte_t` | `uint8_t` | 1 | Flag booleani, enum di piccole dimensioni |
| `integer_t` | `uint32_t` | 4 | Baud rate, porte, intervalli |
| `string_t` | `char[]` | Lunghezza massima | SSID, password, nomi host |
| `ip_t` | `uint32_t` | 4 | Indirizzi IPv4 ([main/core/includes/esp3d_settings.h#156](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L156-L156)) |
| `float_t` | `char[]` | 15 | Valori in virgola mobile (memorizzati come stringa) |

Sources:[main/core/includes/esp3d_settings.h#151-162](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L151-L162)[main/core/includes/esp3d_settings.h#171-173](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L171-L173)

---

## Passo 4: Lettura e scrittura delle impostazioni

Le impostazioni vengono accessibili tramite l'istanza globale `esp3dXsettings` ([main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)).

### Diagramma del flusso di dati

Titolo: Flusso di accesso alle impostazioni

```mermaid
flowchart LR
    subgraph subGraph2 ["Archiviazione (NVS)"]
        FLASH["Partizione flash NVS (ESP3D_X)"]
    end
    subgraph subGraph1 ["Servizio impostazioni (ESP3DSettings)"]
        READ["readByte / readUint32 / readString"]
        WRITE["writeByte / writeUint32 / writeString"]
    end
    subgraph subGraph0 ["Logica dell'applicazione"]
        APP["Schermata/Servizio"]
    end
    APP --> READ
    READ --> FLASH
    APP --> WRITE
    WRITE --> FLASH
```

### Esempio di implementazione

```
#include "esp3d_settings.h"
 
// Reading an integer setting
uint32_t baud = esp3dXsettings.readUint32(ESP3DSettingIndex::esp3d_baud_rate);
 
// Writing a string setting
esp3dXsettings.writeString(ESP3DSettingIndex::esp3d_sta_ssid, "MyNetwork");
```

Sources:[main/core/esp3d_settings.cpp#57](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L57-L57)[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)[main/core/esp100.cpp#80-82](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp#L80-L82)[main/core/esp100.cpp#208-209](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp#L208-L209)

---

## Passo 5: Esposizione nel comando ESP400

Il comando `[ESP400]` esporta le impostazioni verso i client esterni (WebUI, seriale) in formato JSON o di testo ([main/core/commands/esp400.cpp#98-100](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L98-L100)). Per includere la tua impostazione:

1. Definisci etichette/valori: aggiungi array di stringhe per le etichette dell'interfaccia se si tratta di un'impostazione di tipo elenco ([main/core/commands/esp400.cpp#32-36](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L32-L36)).
2. Dispatch: chiama `dispatchSetting()` nella funzione `ESP400` ([main/core/commands/esp400.cpp#128-134](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L128-L134)).

```
// Example in esp400.cpp for a list setting
if (!dispatchSetting(json, "system/system",
                     ESP3DSettingIndex::esp3d_baud_rate, "baud", BaudRateList,
                     BaudRateList, sizeof(BaudRateList) / sizeof(char*), -1,
                     -1, -1, nullptr, true, target, requestId)) {
    esp3d_log_e("Error sending response to clients");
}
```

Sources:[main/core/commands/esp400.cpp#32-36](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L32-L36)[main/core/commands/esp400.cpp#128-134](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L128-L134)[main/core/commands/esp400.cpp#160-166](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L160-L166)

---

## Passo 6: Implementazione dei gestori di comandi manuali

Per le impostazioni che richiedono un'azione immediata (come la modifica dei baud rate o dei temi), vengono implementati comandi `ESP` specifici nella classe `ESP3DCommands` ([main/core/includes/esp3d_commands.h#34](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_commands.h#L34-L34)).

### Flusso di elaborazione dei comandi

Title: Flusso dall'ordine ESP all'aggiornamento delle impostazioni

```mermaid
flowchart TD
    MSG["ESP3DMessage (ad es. #91;ESP281#93;2)"]
    PROC["ESP3DCommands::process()"]
    EXEC["ESP3DCommands::execute_internal_command()"]
    CMD["ESP3DCommands::ESP281()"]
    VAL["esp3dXsettings.isValid*()"]
    SAVE["esp3dXsettings.write*()"]
    ACT["ui_manager.setTheme() (Azione immediata)"]
    RESP["ESP3DCommands::dispatchAnswer()"]
    MSG --> PROC
    PROC --> EXEC
    EXEC --> CMD
    CMD --> VAL
    VAL --> SAVE
    SAVE --> ACT
    ACT --> RESP
```

Sources:[main/core/esp3d_commands.cpp#135-142](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_commands.cpp#L135-L142)[main/core/commands/esp281.cpp#31-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp281.cpp#L31-L108)[main/core/commands/esp132.cpp#29-86](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp#L29-L86)

---

## Step 7: Versionamento dello schema

Quando aggiungi o modifichi delle impostazioni, devi aggiornare il sistema di versionamento per garantire che NVS venga inizializzato correttamente.

- Versione maggiore: incrementa `ESP3D_SETTINGS_VERSION_MAJOR` se modifichi le dimensioni o il tipo di un'impostazione esistente. Questo provoca un reset completo di tutte le impostazioni ai valori predefiniti durante `checkSchemaVersion()` ([main/core/esp3d_settings.cpp#240-244](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L240-L244)).
- Versione minore: incrementa `ESP3D_SETTINGS_VERSION_MINOR` se aggiungi una nuova impostazione. In questo modo le impostazioni esistenti vengono conservate e quella nuova viene inizializzata ([main/core/esp3d_settings.cpp#248-251](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L248-L251)).

Sources:[main/core/esp3d_settings.cpp#233-257](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L233-L257)[main/core/includes/esp3d_settings_version.h#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_version.h#L1-L10)
