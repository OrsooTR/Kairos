export interface Bar {
  t: number; o: number; h: number; l: number; c: number; v: number;
  bv?: number;   // volume acquisti aggressivi (venue con trade)
  fv?: number;   // volume del flusso proiettato (perpetual -> spot)
  fbv?: number;  // acquisti del flusso proiettato
}

export interface SymbolInfo {
  key: string; name: string; venue: string; desc: string;
  tick: number; digits: number; trades: boolean; book: boolean; live: boolean;
  flow: string[]; book_from?: string;
  cat?: string; icon?: { t: string; a?: string; b?: string };
}

/** [tempo ms, prezzo, quantita, lato: 1 acquisto aggressivo, -1 vendita] */
export type Trade = [number, number, number, number];

export interface BookSnap { t: number; bids: [number, number][]; asks: [number, number][]; }

export type ChartType = 'candles' | 'hollow' | 'bars' | 'line' | 'area' | 'heikin' | 'footprint';

export interface Pt { t: number; p: number; }

export interface Drawing {
  id: string; type: string; pts: Pt[];
  color: string; width: number; text?: string; locked?: boolean; hidden?: boolean;
}

export interface IndState { uid: string; id: string; inputs: Record<string, any>; pane: string; hidden?: boolean; style?: import('./chart/plugin').IndStyle; }

export interface ChartState {
  sym: string; tf: number; type: ChartType; inds: IndState[]; paneRatios?: Record<string, number>; rowSize?: number;
}

export interface AppState {
  theme: string;
  v?: number;
  grid: 1 | 2 | 4;
  active: number;
  charts: ChartState[];
  drawings: Record<string, Drawing[]>;
  watch: string[];
  side: { top: string | null; bottom: string | null };
  /** disposizione dei pannelli: zone a sinistra, destra, sotto e finestre flottanti */
  dock?: import('./ui/dock').DockState;
  tz: 'local' | 'utc';
  magnet: boolean;
  bigTradeMin: number;
  sync?: { cross: boolean; symbol: boolean; tf: boolean };
  templates?: { layouts: { name: string; grid: 1 | 2 | 4; charts: ChartState[] }[]; inds: { name: string; inds: IndState[] }[] };
  ticket?: { units: number; type: string };
  /** indicatori rimossi di recente (per rimetterli con un clic) e conteggio d'uso */
  indRecent?: { id: string; inputs: Record<string, any>; sub: boolean; t: number }[];
  indUsage?: Record<string, number>;
  favs?: { key: string; sym: string; name: string; cat: string; icon?: any }[];
  recentSyms?: { key: string; sym: string; name: string; cat: string; icon?: any }[];
}

export interface Alert {
  id: string; s: string; price: number; cond: string; msg: string; repeat: boolean; active: boolean; created: number; fired: number | null; last_price?: number;
  type?: 'price' | 'line' | 'ind'; t1?: number; p1?: number; t2?: number; p2?: number; extend?: string; drawing?: string;
  tf?: number; ind?: { id: string; inputs: Record<string, any> }; plot?: string; target?: 'price' | 'value'; value?: number; label?: string; last_text?: string;
}

/** Linea di prezzo esterna sul grafico (ordini, posizioni, stop, target): trascinabile e annullabile. */
export interface ExtLine {
  id: string; price: number; color: string; text: string; dashed?: boolean;
  drag?: (price: number) => void; cancel?: () => void;
}

export interface BtTrade { t0: number; p0: number; t1: number; p1: number; side: 1 | -1; pl: number; reason?: string; }
