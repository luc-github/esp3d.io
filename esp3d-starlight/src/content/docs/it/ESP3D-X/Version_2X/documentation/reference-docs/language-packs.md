---
title: "Pacchi di lingua"
---

Questa guida spiega come cambiare la lingua del display della pulsantiera, installare o sostituire una lingua tramite scheda SD e scrivere la propria traduzione.

---

## Lingue disponibili

Le schermate della pulsantiera sono mostrate **in inglese per impostazione predefinita**: questa impostazione è integrata nel firmware ed è sempre disponibile, anche se tutte le altre lingue vengono rimosse o si corrompono.

È possibile installare fino a **3 lingue aggiuntive** contemporaneamente. **Francese, spagnolo e italiano** sono inclusi per impostazione predefinita nel firmware.

---

## Cambio lingua sul dispositivo

1. Vai in **Settings → Language**.
2. L'elenco mostra l'inglese più tutte le lingue attualmente installate.
3. Seleziona una lingua e premi il pulsante **Set/Select**.

La modifica viene applicata immediatamente: non è necessario riavviare. Se cambi idea, apri di nuovo la stessa schermata e scegli un'altra lingua (l'inglese è sempre nell'elenco).

Un pulsante **Refresh** in questa schermata rilegge le lingue installate: utile subito dopo aver installato un nuovo pacchetto dalla scheda SD, senza dover uscire e tornare indietro.

---

## Installazione o sostituzione di una lingua tramite scheda SD

> ⚠️ Questo metodo richiede una pulsantiera con uno slot per scheda SD.

1. Procurati un file `ui_<code>.lng` per la lingua che desideri, per esempio `ui_de.lng` per il tedesco. È un file di testo semplice che elenca i testi dei menu tradotti (vedi [Creazione della propria traduzione](#creazione-della-propria-traduzione) qui sotto se ne stai scrivendo una).
2. Copialo nella **radice** della scheda SD (non in una sottocartella).
3. Inserisci la scheda e accendi la pulsantiera. Lo schermo mostra un aggiornamento in corso, poi il dispositivo si riavvia automaticamente.
4. Dopo il riavvio, il file viene rinominato:
   - `ui_de.ok` se è andato tutto bene,
   - `ui_de.bad` se c'era qualcosa che non andava nel file (vedi [Risoluzione dei problemi](#risoluzione-dei-problemi) qui sotto).
5. Apri **Settings → Language** per selezionare la lingua appena installata.

**Quale slot utilizza?** Ogni file `.lng` è destinato a uno dei 3 slot di lingua (dichiarato all'interno del file stesso, vedi `target_slot` qui sotto). Installare un nuovo pacchetto in uno slot **sostituisce** la lingua che al momento vi risiede: per esempio, installando un pacchetto tedesco con lo stesso slot del pacchetto francese predefinito, il francese viene sostituito dal tedesco. L'inglese non viene mai interessato: non è memorizzato in uno slot.

**Installazione di più lingue contemporaneamente:** puoi copiare fino a 3 file `.lng` sulla scheda SD nello stesso momento (uno per slot): tutti vengono applicati durante lo stesso riavvio.

---

## Creazione della propria traduzione

Punto di partenza: il file modello `tools/language_packs/template.lng` nel repository del firmware. Elenca ogni testo traducibile (circa 170 voci) con il relativo valore inglese predefinito, pronto per essere tradotto. Una riferimento completo al formato, con commenti, è disponibile anche in `docs/ui_resources/ui_lang.lng.example`.

### Struttura del file

```ini
[info]
code=de
name=Deutsch
target_slot=1

[translations]
l_0=Deutsch
l_1=Einstellungen
```

- **`[info]`**
  - `code` — un breve codice di lingua (ad esempio `de`, `pt`, `nl`). È ciò che scrivi nel nome del file (`ui_<code>.lng`) e ciò che viene salvato come lingua attiva.
  - `name` — il nome visualizzato nell'elenco **Settings → Language** (ad esempio `Deutsch`).
  - `target_slot` — quale degli 3 slot disponibili occupa questo pacchetto: **1, 2 o 3**. Scegli uno slot che non sia già usato da una lingua che vuoi mantenere (i valori predefiniti inclusi sono francese = 1, spagnolo = 2, italiano = 3).
- **`[translations]`** — una riga per ogni testo, `l_<id>=<testo tradotto>`. Non devi tradurre ogni singola riga: qualsiasi riga che ometti (o cancelli) semplicemente ripiega sul testo inglese sul dispositivo: non vedrai mai un'etichetta rotta o vuota.

### Regole e restrizioni

- **Mantieni i segnaposto `%d`, `%s`, `%c` esattamente come appaiono** nel testo inglese, nello stesso ordine: il firmware li riempie a runtime con un numero, un testo o una lettera (per esempio un numero di utensile o un conteggio di errori). Se una riga tradotta non ha esattamente gli stessi segnaposto del testo inglese, il firmware la ignora e mostra il testo inglese (quindi un errore non può mai bloccare la pulsantiera, ma quella riga resta in inglese).
- **Il set di caratteri è limitato** a ciò che il font dello schermo della pulsantiera supporta: lettere, cifre e punteggiatura standard (ASCII), il simbolo di grado, i rovesciati `¡` e `¿` e le lettere latine accentate usate in francese/spagnolo/tedesco/italiano/portoghese (à, é, ü, ñ, ç, ...). I caratteri esterni a questo set — come le legature `œ`/`æ`, le virgolette angolari «», le virgolette "intelligenti" curve o le scritture non latine (cirillico, cinese, arabo, ...) — non hanno un simbolo corrispondente sullo schermo e non verranno visualizzati correttamente. Usa virgolette e apostrofi diritti semplici.
- **Le sequenze di escape** `\n` (a capo), `\t` (tab), `\r` e `\\` sono supportate nel testo tradotto, come nel sorgente inglese.
- **Mantieni le traduzioni ragionevolmente brevi.** Pulsanti ed etichette hanno spazio limitato sul piccolo schermo della pulsantiera: una traduzione molto più lunga dell'originale inglese potrebbe essere tagliata con `...`.
- **Gli ID (`l_<id>`) sono fissi**: non rinumerarli né riutilizzarli da solo. Se stai aggiornando un pacchetto esistente dopo un aggiornamento del firmware, riscarica il `template.lng` attuale per vedere gli id aggiunti di recente, invece di indovinare i numeri.

### Controllo del lavoro

I tre pacchetti inclusi — `resources/lang/ui_fr.lng`, `ui_es.lng`, `ui_it.lng` nel repository del firmware — sono esempi completi e funzionanti che puoi aprire come riferimento (formattazione, sequenze di escape, lunghezza delle righe nella pratica).

---

## Risoluzione dei problemi

| Sintomo | Causa probabile | Soluzione |
|---|---|---|
| Il file diventa `ui_<code>.bad` dopo il riavvio | `target_slot` mancante, fuori intervallo (deve essere 1-3) o già usato in modo errato; `code`/`name` mancanti; il file non contiene righe di traduzione valide; oppure il file è più grande della dimensione fissa del pacchetto (8 KB) | Controlla che la sezione `[info]` sia completa e che `target_slot` sia 1, 2 o 3; rimuovi commenti/voce non necessari se il file è troppo grande |
| La nuova lingua non appare in **Settings → Language** | Il file non è stato rinominato in `.ok` (controlla se invece è `.bad`) oppure il file non si trova nella radice della scheda SD | Controlla l'esito della rinomina; assicurati che il file si trovi direttamente nella radice della scheda, non in una sottocartella |
| Alcune etichette sono ancora in inglese dopo il cambio di lingua | Il pacchetto installato non include una traduzione per quel testo specifico (manca una riga `l_<id>`) | Comportamento atteso: un pacchetto parziale ripiega sempre sull'inglese per tutto ciò che non traduce; aggiungi la/le righe mancanti se vuoi che venga tradotto |
| Il testo appare errato/assente sullo schermo (riquadri vuoti, caratteri sbagliati) | La traduzione usa un carattere non supportato dal font della pulsantiera (vedi [restrizione del set di caratteri](#regole-e-restrizioni)) | Sostituisci il carattere non supportato con un equivalente ASCII semplice |
| Il testo di un pulsante/etichetta viene troncato con `...` | La traduzione è visibilmente più lunga dell'originale inglese e non rientra nello spazio disponibile | Accorcia la traduzione |

---

## Vedi anche

- [`ui_resources_customization.md`](ui-resources-customization.md) — personalizzazione di icone, font e colori del tema (stesso meccanismo di aggiornamento tramite scheda SD, stessa partizione `ui_resources`).
- `docs/ui_resources/ui_lang.lng.example` — riferimento completo e commentato del formato `.lng`.
- `docs/ui_resources/development.md`, sezione "Language packs (LNG1 blobs)": riferimento tecnico/interno (struttura della partizione, meccanismo di mappatura degli id) per gli sviluppatori del firmware.
