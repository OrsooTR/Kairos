import type { Bar } from '../types';
import type { S } from './ta';
import type { ChartTheme } from './theme';

export interface Input {
  key: string; label: string; type: 'int' | 'float' | 'color' | 'bool' | 'select';
  def: any; min?: number; max?: number; step?: number; options?: string[];
  /** sezione nella finestra delle impostazioni */
  group?: string;
  /** breve spiegazione mostrata sotto il campo */
  hint?: string;
}

/** Cella di una tabella sul grafico o in un pannello. */
export type Cell = string | number | null | {
  t: string; c?: string; bg?: string; b?: boolean; a?: 'l' | 'r' | 'c'; dim?: boolean;
  /** barra orizzontale dietro al testo: valore da -1 a 1 (negativo = verso sinistra) */
  bar?: number; barColor?: string;
};
export interface TableSpec { title?: string; color?: string; head?: Cell[]; rows: Cell[][]; foot?: string; }

export interface PlotSpec {
  key: string; label: string; kind: 'line' | 'hist' | 'dots' | 'step' | 'cross' | 'area' | 'none';
  color: string; width?: number; dash?: number[];
  /** colore per barra (null = colore di default) */
  colors?: (string | null)[];
  scale?: boolean; // contribuisce all'autoscala (default true)
  legend?: boolean;
  /** per 'area': livello di base del riempimento (default: fondo del riquadro o zero) */
  base?: number;
}
export interface FillSpec { a: string; b: string; color: string; }
/** Fascia orizzontale tra due valori (es. ipercomprato/ipervenduto). */
export interface BandSpec { lo: number; hi: number; color: string; }

export interface Out {
  s: Record<string, S>;
  plots: PlotSpec[];
  fills?: FillSpec[];
  levels?: { v: number; color?: string; dash?: number[]; label?: string }[];
  bands?: BandSpec[];
  range?: [number, number];
  extra?: any;
}

export interface CompCtx {
  bars: Bar[]; inp: Record<string, any>; tfMs: number; theme: ChartTheme; chart: any;
}

export interface DrawCtx {
  g: CanvasRenderingContext2D; chart: any; theme: ChartTheme;
  x: (i: number) => number; y: (p: number) => number;
  from: number; to: number; bs: number; top: number; height: number; plotW: number;
}

export interface IndDef {
  id: string; name: string; short?: string; cat: string; pane: 'main' | 'sub';
  desc?: string;
  inputs: Input[];
  needsTrades?: boolean; needsBook?: boolean; needsLiq?: boolean;
  compute(c: CompCtx): Out;
  /** tabella informativa sul grafico (calcolata a ogni disegno, puo' contenere conti alla rovescia) */
  table?(out: Out, inp: Record<string, any>, chart: any): TableSpec | null;
  /** posizione predefinita della tabella ('off' se di solito non serve) */
  tableDefault?: TablePos;
  /** pannello dedicato con analisi complete (id: 'options' | 'cot' | 'derivs' | 'liq' | 'calendar' | 'corr') */
  panel?: string;
  /** disegno personalizzato (sotto o sopra le serie) */
  draw?(d: DrawCtx, out: Out, inp: Record<string, any>): void;
  drawBehind?: boolean;
  /** estremi da includere nell'autoscala del grafico principale */
  scaleRange?(out: Out, from: number, to: number): [number, number] | null;
}

export type TablePos = 'off' | 'tr' | 'tl' | 'br' | 'bl';

/** Personalizzazione grafica di un'istanza di indicatore, indipendente dai parametri di calcolo. */
export interface PlotStyle { hide?: boolean; color?: string; width?: number; dash?: 'solid' | 'dashed' | 'dotted'; kind?: PlotSpec['kind']; }
export interface IndStyle {
  plots?: Record<string, PlotStyle>;
  opacity?: number;        // 0.1 - 1
  fills?: boolean;         // riempimenti tra serie
  fillAlpha?: number;      // moltiplicatore 0 - 3
  levels?: boolean;        // livelli orizzontali
  bands?: boolean;         // fasce
  hist4?: boolean;         // istogrammi a 4 colori (crescente/calante sopra/sotto zero)
  axis?: boolean;          // etichette sull'asse dei prezzi
  legendVals?: boolean;    // valori nella legenda
  table?: TablePos;
  tableSize?: 's' | 'm' | 'l';
  prec?: number;           // decimali (-1 = automatico)
  tfs?: string[];          // gruppi di timeframe su cui l'indicatore e' nascosto
}
export const TF_GROUPS: { k: string; label: string; test: (tfSec: number) => boolean }[] = [
  { k: 's', label: 'Secondi', test: t => t > 0 && t < 60 },
  { k: 'm1', label: '1 – 5 minuti e barre tick, volume, range', test: t => t < 0 || (t >= 60 && t <= 300) },
  { k: 'm15', label: '10 – 30 minuti', test: t => t > 300 && t <= 1800 },
  { k: 'h1', label: '1 – 4 ore', test: t => t > 1800 && t <= 14400 },
  { k: 'd1', label: 'Giornaliero e oltre', test: t => t > 14400 },
];
