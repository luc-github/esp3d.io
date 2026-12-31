---
title: "Time Service — Riferimento ESP3D-X"
---

# Time Service — Riferimento ESP3D-X

Guard: `ESP3D_TIMESTAMP_FEATURE`

Il servizio orologio gestisce la sincronizzazione dell'orologio di sistema. Se abilitato, può sincronizzarsi tramite NTP (ora da Internet) oppure accettare un timestamp fornito manualmente. Fa parte del gruppo **Network & Web Services** e richiede una connessione WiFi STA attiva per funzionare con NTP.

---

## File

| File | Ruolo |
|---|---|
| `main/modules/time/esp3d_time_service.h` | Dichiarazione della classe `TimeService` |
| `main/modules/time/esp3d_time_service.cpp` | Implementazione completa |

---

## Istanza globale

```cpp
extern TimeService esp3dTimeService;
```

Un singolo singleton definito nel file `.cpp`. Tutte le chiamate usano direttamente questa istanza.

---

## Dichiarazione della classe

```cpp
class TimeService final {
 public:
  TimeService();
  ~TimeService();
  bool begin();
  void end();
  void handle();
  const char* getCurrentTime();
  const char* getTimeZone();
  bool updateTimeZone(bool fromsettings = false);
  bool setTime(const char* stime);
  bool setTimeZone(const char* stime);
  bool started();
  bool isInternetTime(bool readfromsettings = false);
 private:
  int _get_time_zone_offset_min();
  bool _started;
  uint64_t _dispatch_time;
  bool _is_internet_time;
  std::string _time_zone;
  std::string _server_url[CONFIG_LWIP_SNTP_MAX_SERVERS];
  uint8_t _server_count;
};
```

---

## Ciclo di vita

### `begin()` → `bool`

1. Chiama `end()` incondizionatamente per azzerare qualsiasi stato precedente.
2. Applica il fuso orario corrente tramite `updateTimeZone(true)` indipendentemente dall'impostazione dell'ora da Internet.
3. Se `esp3d_use_internet_time` **non** è impostato, restituisce immediatamente `true` (modalità manuale — fuso orario applicato, SNTP non avviato).
4. Verifica la modalità di rete attiva. NTP viene avviato solo nella **modalità WiFi STA** (`ESP3DNetworkMode::wifi_sta`). Tutte le altre modalità — off, AP, AP-config, AP-limited, BT-serial, BT-BLE — restituiscono `false`.
5. Carica gli URL dei server NTP dalle chiavi NVS `esp3d_time_server1`, `esp3d_time_server2`, `esp3d_time_server3` (fino a `CONFIG_LWIP_SNTP_MAX_SERVERS` server; le stringhe vuote vengono ignorate).
6. Configura `SNTP_OPMODE_POLL` e `SNTP_SYNC_MODE_IMMED`, registra ogni server e chiama `esp_sntp_init()`.
7. Registra il tick iniziale in `_dispatch_time` per avviare il conto alla rovescia del timeout.

### `handle()`

Chiamato dal loop principale dell'applicazione. Attivo solo quando `_started` è `true` e `_dispatch_time != 0` (in attesa della sincronizzazione NTP).

**Intervallo di polling:** ogni `TIMEOUT_NTP_REFRESH` = **5 000 ms**.

A ogni polling:
- Chiama `time(nullptr)` e verifica se il risultato è successivo al 1970 (`> 0`).
- Se l'ora è valida: formatta il timestamp e lo invia a `ESP3DValuesIndex::status_bar_label` (quando `ESP3D_HAS_STATUS_BAR` è definito), quindi imposta `_dispatch_time = 0` per fermare il polling.
- In caso di timeout (`elapsed > TIMEOUT_NTP_REQUEST` = **180 000 ms**): registra il fallimento nel log, imposta `_dispatch_time = 0` e si ferma senza ulteriori tentativi.

### `end()`

Arresta SNTP (`esp_sntp_stop()`) se era stato avviato, ripristina tutti i membri privati ai valori predefiniti e imposta `_started = false`.

---

## Costanti di temporizzazione

| Costante | Valore | Scopo |
|---|---|---|
| `TIMEOUT_NTP_REQUEST` | 180 000 ms (3 min) | Attesa massima per una sincronizzazione NTP riuscita dopo `begin()` |
| `TIMEOUT_NTP_REFRESH` | 5 000 ms | Intervallo tra i controlli di polling di `handle()` |

---

## Configurazione NTP

| Chiave di impostazione NVS | Significato |
|---|---|
| `esp3d_use_internet_time` | `true` = sincronizzazione NTP; `false` = solo manuale |
| `esp3d_time_server1` | URL del server NTP primario |
| `esp3d_time_server2` | URL del server NTP secondario |
| `esp3d_time_server3` | URL del server NTP terziario |

SNTP è configurato con:
- `SNTP_OPMODE_POLL` — polling periodico
- `SNTP_SYNC_MODE_IMMED` — applica immediatamente l'ora ricevuta (non con aggiustamento graduale)

---

## Gestione del fuso orario

### Formato di archiviazione (chiave NVS `esp3d_timezone`)

```
+HH:MM   east of UTC   (e.g. "+05:30" for IST)
-HH:MM   west of UTC   (e.g. "-05:00" for EST)
```

### Inversione del segno POSIX

La variabile di ambiente POSIX `TZ` usa il **segno opposto** rispetto alla convenzione dell'offset UTC. `updateTimeZone()` inverte il segno prima di chiamare `setenv("TZ", ...)` / `tzset()`:

| Valore NVS | Stringa `TZ` risultante |
|---|---|
| `+05:30` | `GMT-5:30` |
| `-05:00` | `GMT+5:00` |
| `+00:00` | `GMT-0:00` |

### `updateTimeZone(bool fromsettings = false)` → `bool`

- `fromsettings = true`: legge prima `esp3d_timezone` da NVS.
- `fromsettings = false` (predefinito): usa il membro `_time_zone` memorizzato nella cache.
- Verifica che la stringa rispetti il formato `[+-]HH:MM`.
- Chiama `setenv("TZ", converted, 1)` e poi `tzset()`.
- Restituisce `false` se il formato non è valido o se `setenv` fallisce.

### `setTimeZone(const char* stime)` → `bool`

Salva la stringa in `_time_zone` e chiama `updateTimeZone()`. **Non** la rende persistente in NVS: se la persistenza è necessaria, chi chiama deve salvare nelle impostazioni.

### `getTimeZone()` → `const char*`

Restituisce `_time_zone.c_str()`. Valido fino alla successiva chiamata di `setTimeZone()` o `end()`.

### `_get_time_zone_offset_min()` → `int` (privato)

Restituisce l'offset del fuso orario in **minuti**, con il segno negato per i fusi `+` (convenzione POSIX). Usato da `setTime()` per calcolare il `timeval` corretto quando si applica un timestamp fornito manualmente.

---

## Ora manuale

### `setTime(const char* stime)` → `bool`

Analizza una stringa di timestamp ISO-8601 e imposta l'orologio di sistema tramite `settimeofday()`.

Formati accettati:
- `%Y-%m-%dT%H:%M:%S` (con i secondi)
- `%Y-%m-%dT%H:%M` (senza secondi)

Qualsiasi suffisso del fuso orario presente nella stringa viene ignorato; viene invece applicato l'offset `_time_zone` memorizzato tramite `_get_time_zone_offset_min()`.

Restituisce `false` se l'analisi fallisce.

---

## Output dell'ora corrente

### `getCurrentTime()` → `const char*`

Restituisce l'ora locale corrente formattata come:

```
%Y-%m-%d %H:%M:%S
```

Esempio: `"2026-09-01 14:32:07"`

> **Attenzione:** il valore restituito punta a un **buffer statico** interno. Viene sovrascritto a ogni chiamata e **non è thread-safe** tra chiamanti concorrenti.

---

## Integrazione con la barra di stato

Quando `ESP3D_HAS_STATUS_BAR` è definito, `handle()` invia la stringa dell'ora formattata al sistema osservabile dopo una sincronizzazione NTP riuscita:

```cpp
esp3dValues.set(ESP3DValuesIndex::status_bar_label,
                getCurrentTime(),
                ESP3DValuesCbAction::Update);
```

Questo aggiornamento viene eseguito una sola volta — immediatamente dopo la ricezione della prima ora valida — non a ogni tick di polling.

---

## Vincoli della modalità di rete

L'avvio di NTP dipende dalla modalità di rete al momento della chiamata di `begin()`:

| Modalità di rete | NTP avviato |
|---|---|
| `wifi_sta` | Sì |
| `wifi_ap` | No |
| `wifi_ap_config` | No |
| `wifi_ap_limited` | No |
| `off` | No |
| `bt_serial` | No |
| `bt_ble` | No |

In tutte le modalità diverse da STA, `begin()` restituisce `false`. Il fuso orario viene comunque applicato incondizionatamente.

---

## Interrogazione dello stato

| Metodo | Restituisce |
|---|---|
| `started()` | `true` se `begin()` è riuscito e `end()` non è ancora stato chiamato |
| `isInternetTime(bool readfromsettings = false)` | `true` se la modalità NTP è attiva; legge da NVS quando `readfromsettings = true` |

---

## Riepilogo delle chiavi di impostazione

| Chiave | Letta da |
|---|---|
| `esp3d_use_internet_time` | `begin()`, `isInternetTime()` |
| `esp3d_timezone` | `updateTimeZone()` |
| `esp3d_time_server1` | `begin()` |
| `esp3d_time_server2` | `begin()` |
| `esp3d_time_server3` | `begin()` |

Tutte le letture passano da [ESP3DSettings](config_file.md) (con NVS come supporto).

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [Connection management](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Fornisce la modalità di rete attiva interrogata in `begin()` per condizionare l'avvio di NTP |
| [ESP3DSettings](config_file.md) | Letture NVS per tutte e cinque le chiavi di impostazione |
| [ESP3DValues](values.md) | Riceve l'invio di `status_bar_label` dopo una sincronizzazione NTP riuscita |
| [mDNS](mdns.md) | Annuncia `time = "ntp"` / `"manual"` nel record TXT `_device-info._tcp` |
