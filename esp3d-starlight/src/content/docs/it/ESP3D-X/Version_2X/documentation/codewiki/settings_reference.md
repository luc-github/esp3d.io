---
title: "Riferimento delle impostazioni"
---

# Riferimento delle impostazioni
File sorgente rilevanti

- [main/core/commands/esp132.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp)
- [main/core/commands/esp133.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp)
- [main/core/includes/esp3d_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc)
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)
- [main/target/cnc/grblhal/esp3d_data_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_data_type.h)
- [main/target/cnc/grblhal/esp3d_target.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target.h)
- [main/target/cnc/grblhal/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc)

Questa pagina fornisce un riferimento completo di tutte le impostazioni configurabili del firmware della pulsantiera CNC PiBot. Ogni impostazione è identificata da un valore di enumerazione `ESP3DSettingIndex`, memorizzato nella memoria flash NVS con una chiave univoca (max 15 caratteri), e dispone di metadati associati che includono tipo, dimensione, valore predefinito e mappatura facoltativa del file INI.

Per informazioni sull'architettura delle impostazioni e sullo schema X-macro usato per generare questi dati, consulta **4.1 Architettura delle impostazioni** Per i metodi di validazione e la gestione dei valori predefiniti, consulta **4.2 Sistema di validazione** Per esportare le impostazioni tramite il comando ESP400, consulta **4.4 Comando ESP400**

---

## Struttura della definizione delle impostazioni

Tutte le impostazioni sono definite tramite uno schema X-macro nei seguenti file:

- [main/core/includes/esp3d_settings_defs.inc#47-240](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L47-L240) - Impostazioni del sistema principale, della rete e dell'interfaccia web.
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#25-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L25-L275) - Impostazioni specifiche del target FluidNC.
- [main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-250](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L250) - Impostazioni specifiche del target grblHAL.

Ogni definizione di impostazione si espande in più artefatti di codice:

### Mappatura dalla definizione al codice

Il diagramma seguente collega le definizioni delle impostazioni in linguaggio naturale alle rispettive entità di codice.

```mermaid
flowchart TD
    subgraph subGraph3 ["Oggetti di runtime"]
        DESC["ESP3DSettingDescription struct {index, nvs_key, type, size}"]
        CLASS["istanza esp3dXsettings della classe ESP3DSettings"]
    end
    subgraph subGraph2 ["Artefatti generati"]
        ENUM["ESP3DSettingIndex enum esp3d_baud_rate esp3d_x_jog_steps"]
        DATA["ESP3DSettingsData#91;#93; array di ESP3DSettingDescription"]
    end
    subgraph subGraph1 ["Espansione X-Macro (spazio delle entità di codice)"]
        XMACRO["ESP3D_SET_DEF macro (enum_name, nvs_key, type, size, default, ini_info)"]
    end
    subgraph subGraph0 ["File di definizione (spazio del linguaggio naturale)"]
        CORE_DEF["esp3d_settings_defs.inc 'Velocità seriale'"]
        TARGET_DEF["esp3d_target_settings_defs.inc 'passi jog asse X'"]
    end
    CORE_DEF --> XMACRO
    TARGET_DEF --> XMACRO
    XMACRO --> ENUM
    XMACRO --> DATA
    DATA --> DESC
    DESC --> CLASS
```

Fonti:[main/core/includes/esp3d_settings_defs.inc#1-26](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L1-L26)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#1-18](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L1-L18)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#1-18](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L1-L18)

---

## Tipi di impostazione

Le impostazioni sono fortemente tipizzate tramite l'enumerazione `ESP3DSettingType`:

| Tipo | Tipo C | Archiviazione | Descrizione |
| --- | --- | --- | --- |
| `byte_t` | `uint8_t` | 1 byte | Flag booleani, enumerazioni 0-255 |
| `integer_t` | `uint32_t` | 4 byte | Numeri di porte, timeout, baud rate |
| `string_t` | `const char*` | Variabile | Nomi host, SSID, password, script |
| `ip_t` | `uint32_t` | 4 byte | Indirizzi IPv4 (memorizzati come intero compatto) |
| `float_t` | `const char*` | Max 15 caratteri | Valori in virgola mobile memorizzati come stringhe |

Sources:[main/core/includes/esp3d_settings_defs.inc#49-149](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L49-L149)

---

## Dettagli dell'archiviazione NVS

Le impostazioni sono memorizzate nella memoria flash NVS con regole di prefisso specifiche per garantire l'unicità entro il limite di 15 caratteri della chiave.

| Prefisso | Categoria | Chiave di esempio |
| --- | --- | --- |
| `sys_` | Sistema / Versione | `sys_baud` |
| `net_` | Rete / Nome host | `net_hostname` |
| `sta_` | WiFi Station | `sta_ssid` |
| `ap_` | WiFi Access Point | `ap_ssid` |
| `ui_` | Interfaccia utente | `ui_lang` |
| `scr_` | Schermo / Display | `scr_bright` |
| `tgt_` | Specifico del target | `tgt_mpg` |
| `jog_` | Configurazione jogging | `jog_x_steps` |

Sorgenti:[main/core/includes/esp3d_settings_defs.inc#12-15](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L12-L15)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#12-15](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L12-L15)

---

## Riferimento delle impostazioni principali

### Impostazioni di sistema

Impostazioni che controllano il comportamento del sistema principale e la comunicazione seriale.

| Impostazione | Chiave NVS | Tipo | Dimensione | Predefinito | Sezione/chiave INI | Descrizione |
| --- | --- | --- | --- | --- | --- | --- |
| `esp3d_version` | `sys_version` | string_t | 25 | `"Invalid data"` | NO_INI | Tracciamento interno della versione |
| `esp3d_baud_rate` | `sys_baud` | integer_t | 4 | `UART_BAUD_RATE_STR` | system/Baud_rate | Baud rate seriale UART |
| `esp3d_spi_divider` | `sys_spi_div` | byte_t | 1 | `1` | NO_INI | Divisore SPI per la scheda SD |
| `esp3d_radio_boot_mode` | `net_radio_boot` | byte_t | 1 | `1` | services/Radio_enabled | Radio abilitata all'avvio (0=disattivata, 1=attivata) |

Sources:[main/core/includes/esp3d_settings_defs.inc#47-76](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L47-L76)

---

### Impostazioni di rete e WiFi

Configurazione per la connettività e i servizi wireless.

| Impostazione | Chiave NVS | Tipo | Dimensione | Predefinito | Descrizione |
| --- | --- | --- | --- | --- | --- |
| `esp3d_radio_mode` | `net_radio_mode` | byte_t | 1 | `3` (WiFi) / `4` (BT) | 0=OFF, 1=STA, 2=AP, 3=Setup, 4=BT, 5=BLE |
| `esp3d_fallback_mode` | `sta_fallback` | byte_t | 1 | `3` | Fallback se la connessione STA fallisce |
| `esp3d_hostname` | `net_hostname` | string_t | 32 | `ESP3D_HOSTNAME` | Nome di rete del dispositivo |
| `esp3d_sta_ssid` | `sta_ssid` | string_t | 32 | `""` | WiFi Station SSID |
| `esp3d_sta_ip_mode` | `sta_ip_mode` | byte_t | 1 | `0` | 0=DHCP, 1=Static |
| `esp3d_ap_ssid` | `ap_ssid` | string_t | 32 | `"esp3dx"` | SSID dell'Access Point WiFi |
| `esp3d_http_port` | `http_port` | integer_t | 4 | `80` | Porta del Web Server |

Sources:[main/core/includes/esp3d_settings_defs.inc#79-240](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L79-L240)

---

### Impostazioni dell'interfaccia e del display

Impostazioni per l'interfaccia touchscreen basata su LVGL e la gestione dell'alimentazione.

| Impostazione | Chiave NVS | Tipo | Dimensione | Predefinito | Descrizione |
| --- | --- | --- | --- | --- | --- |
| `esp3d_ui_language` | `ui_lang` | string_t | 16 | `"en"` | Codice lingua per l'interfaccia |
| `esp3d_ui_theme` | `ui_theme` | byte_t | 1 | `0` | UI Theme (0=Light, 1=Dark) |
| `esp3d_screen_brightness` | `scr_bright` | byte_t | 1 | `255` | Livello di retroilluminazione attivo (0-255) |
| `esp3d_screen_dim_brightness` | `scr_dim_bright` | byte_t | 1 | `50` | Livello di retroilluminazione ridotta |
| `esp3d_screen_timeout` | `scr_timeout` | integer_t | 4 | `60` | Secondi prima della riduzione della luminosità |
| `esp3d_screen_off_timeout` | `scr_off_timeout` | integer_t | 4 | `300` | Secondi prima della sospensione |

Sources:[main/core/includes/esp3d_settings_defs.inc#630-675](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L630-L675)

---

## Impostazioni specifiche del target (FluidNC / grblHAL)

Queste impostazioni sono definite nei file `.inc` specifici del target e gestiscono il comportamento della pulsantiera CNC.

### Configurazione del jog (passi e velocità di avanzamento)

I valori di jog sono memorizzati come stringhe separate da punti e virgola per consentire il popolamento dinamico dei menu di selezione dell'interfaccia.

| Impostazione | Chiave NVS | Tipo | Dimensione | Predefinito | Asse |
| --- | --- | --- | --- | --- | --- |
| `esp3d_x_jog_steps` | `jog_x_steps` | string_t | 128 | `"0.01;0.1;1;10;50;100"` | X |
| `esp3d_z_jog_steps` | `jog_z_steps` | string_t | 128 | `"0.01;0.1;1;10;50"` | Z |
| `esp3d_x_jog_feedrates` | `jog_x_feed` | string_t | 128 | `"100;500;1000;2000;5000"` | X |
| `esp3d_a_jog_feedrates` | `jog_a_feed` | string_t | 128 | `"60;180;360;720;1440"` | A |

Sources:[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#75-172](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L75-L172)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#90-187](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L90-L187)

### Flag delle funzionalità dell'interfaccia e regolazioni hardware

| Impostazione | Chiave NVS | Tipo | Dimensione | Predefinito | Descrizione |
| --- | --- | --- | --- | --- | --- |
| `esp3d_probe_enabled` | `tgt_probe` | byte_t | 1 | `1` | Mostra la schermata Probe nell'interfaccia |
| `esp3d_macros_enabled` | `tgt_macros` | byte_t | 1 | `1` | Mostra la schermata Macro nell'interfaccia |
| `esp3d_change_tool_enabled` | `tgt_tool_chg` | byte_t | 1 | `1` | Mostra la schermata Cambio utensile nell'interfaccia |
| `esp3d_mpg_enabled` | `tgt_mpg` | byte_t | 1 | `0` | Modalità token MPG di grblHAL (solo grblHAL) |
| `esp3d_swap_rx_tx` | `tgt_swap_rxtx` | byte_t | 1 | `0` | Scambia i pin RX/TX della UART |
| `esp3d_bypass_safety_focus` | `tgt_byp_safe` | byte_t | 1 | `0` | Ignora il controllo safety focus |
| `esp3d_jog_show_all_axes` | `tgt_all_axes` | byte_t | 1 | `0` | Elenco impostazioni: impostazioni di jog dei 6 assi (1) o solo degli assi rilevati (0) |
| `esp3d_jog_position_unit` | `tgt_jog_pos_u` | byte_t | 1 | `0` | Jog e sonda nell'unità di report, con una parola di unità in ogni riga `$J` / sonda (1), oppure nell'unità modale G20/G21 (0). Etichetta *Commands in position unit*. INI `[pendant] Jog_in_position_unit` |

Sorgenti:[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-83](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L83)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#25-68](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L25-L68)

---

## Flusso dei dati delle impostazioni e accesso

Il diagramma seguente illustra il flusso dei dati dall'archiviazione NVS attraverso la classe `ESP3DSettings` verso processori di comandi specifici come `ESP132` (indirizzo socket) e `ESP133` (porta socket).

### Flusso di accesso ai comandi

```mermaid
flowchart LR
    subgraph subGraph2 ["Comandi (entità di codice)"]
        ESP132["ESP3DCommands::ESP132 (indirizzo client socket)"]
        ESP133["ESP3DCommands::ESP133 (porta client socket)"]
    end
    subgraph Management
        CLASS["ESP3DSettings esp3dXsettings"]
        READ_INT["readUint32()"]
        READ_STR["readString()"]
    end
    subgraph Storage
        NVS["NVS Flash 'ESP3D_X'"]
    end
    NVS --> READ_INT
    NVS --> READ_STR
    READ_INT --> CLASS
    READ_STR --> CLASS
    CLASS --> ESP132
    CLASS --> ESP133
```

Sorgenti:[main/core/commands/esp132.cpp#29-86](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp#L29-L86)[main/core/commands/esp133.cpp#29-83](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp#L29-L83)

## Persistenza dello stato a runtime

Alcune impostazioni non sono destinate alla configurazione INI ma vengono salvate in NVS per mantenere lo stato dell'interfaccia tra i riavvii. Usano la macro `NO_INI`.

- Indici del jog:`esp3d_x_jog_step_idx`, `esp3d_x_jog_feedrate_idx`, ecc. [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#179-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L179-L275)
- Specifiche del target:`esp3d_swap_rx_tx` viene usata per la configurazione della UART hardware. [main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-30](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L30)

Sorgenti:[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#179-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L179-L275)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#194-250](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L194-L250)
