# Brand

## Il marchio

Una **C aperta che è anche il quadrante di un orologio**, su una tessera blu. L'anello bianco è
la pianificazione; le lancette sono il job che parte in orario; il punto verde nell'apertura
dell'anello è il segnale di un'esecuzione completata. Il marchio racconta il prodotto in
un'immagine: lavoro ricorrente, puntuale, con un risultato visibile.

Il file è `docs-site/docs/_shared/assets/logo.svg`; è anche la favicon della documentazione.
Lasciare attorno al marchio uno spazio libero di almeno un quarto della sua larghezza. Non
ricolorarlo, deformarlo o ruotarlo.

## Nome e tono

- **Nome:** CronForge. Cron è la pianificazione; la forgia è il luogo in cui il lavoro
  ricorrente viene modellato, verificato e governato.
- **Categoria:** Automazione aziendale e orchestrazione dei job.
- **Promessa:** Dagli script ERP ricorrenti ai flussi ibridi cloud e on-prem, sulla tua
  infrastruttura.
- **Tono:** professionale e preciso. Frasi brevi, termini espliciti, niente superlativi, punti
  esclamativi, icone o emoji.

## Palette

| Nome | Esadecimale | Ruolo | Contrasto |
| --- | --- | --- | --- |
| Ink Navy | `#0B1B36` | Intestazione e schede in entrambi i temi, titoli | 17,2:1 con il bianco |
| Deep Navy | `#162E57` | Stati interattivi su superfici chiare | 13,4:1 sul bianco |
| Forge Blue | `#1D4ED8` | Link e accento su superfici chiare; la tessera del marchio | 6,7:1 sul bianco |
| Sky Blue | `#93C5FD` | Link e accento su superfici scure | 10,1:1 su Night |
| Signal Green | `#34D399` | Il punto del marchio; scheda e voce di navigazione attive, solo sul blu notte | 8,9:1 su Ink Navy |
| Slate | `#475569` | Testo secondario | 7,6:1 sul bianco |
| Night | `#0A1628` | Sfondi scuri | |
| Paper | `#F8FAFC` | Sfondi chiari | |

## Contrasto

Rapporti calcolati con la formula WCAG 2.1. Il testo richiede almeno 4,5:1 (AA).

| Primo piano | Sfondo | Rapporto | Uso |
| --- | --- | --- | --- |
| Bianco | Ink Navy | 17,2:1 | Testo di intestazione e schede |
| Bianco | Ink Navy con il 12% di bianco (`#28364E`) | 12,2:1 | Campo di ricerca nell'intestazione |
| Bianco al 70% (`#B6BBC3`) | Ink Navy | 8,9:1 | Schede inattive |
| Deep Navy | Bianco | 13,4:1 | Pulsanti primari nel tema chiaro |
| Forge Blue | Bianco | 6,7:1 | Link e accento nel tema chiaro |
| Sky Blue | Night | 10,1:1 | Link e accento nel tema scuro |
| Signal Green | Ink Navy | 8,9:1 | Indicatori su intestazione e navigazione |
| Signal Green | Bianco | 1,9:1 | Non per il testo |

Regole che derivano da questi valori:

- Signal Green non è mai testo su sfondo chiaro. Compare solo come indicatore sul blu notte: la
  scheda attiva e la voce di navigazione attiva.
- Sulle superfici chiare il colore di accento e dei link è Forge Blue; su quelle scure è Sky
  Blue.
- Intestazione e schede sono Ink Navy in entrambi i temi, con testo bianco.

## Tipografia

- **Inter**, il carattere del tema della documentazione: interfaccia e documenti.
- Un carattere monospaziato per codice, identificatori e comandi.

## Stile

- La documentazione segue il sistema visivo condiviso con Wayloop, Fairmark e PLCLake:
  intestazione e schede blu notte, un solo accento per prodotto, un hero centrato nella pagina
  iniziale, schede delle funzionalità su due colonne.
- Niente icone, emoji o simboli decorativi nella documentazione e nel README; i riquadri hanno
  un titolo e nessuna icona.
- I valori qui sopra sono definiti una sola volta in
  `docs-site/docs/_shared/stylesheets/extra.css`.
