import type { Bar } from '../types';
import type { S } from './ta';
import type { ChartTheme } from './theme';

export interface Input {
  key: string; label: string; type: 'int' | 'float' | 'color' | 'bool' | 'select';
  def: any; min?: number; max?: number; step?: number; options?: string[];
}

export interface PlotSpec {
  key: string; label: string; kind: 'line' | 'hist' | 'dots' | 'step' | 'cross' | 'none';
  color: string; width?: number; dash?: number[];
  /** colore per barra (null = colore di default) */
  colors?: (string | null)[];
  scale?: boolean; // contribuisce all'autoscala (default true)
  legend?: boolean;
}
export interface FillSpec { a: string; b: string; color: string; }

export interface Out {
  s: Record<string, S>;
  plots: PlotSpec[];
  fills?: FillSpec[];
  levels?: { v: number; color?: string; dash?: number[] }[];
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
  /** disegno personalizzato (sotto o sopra le serie) */
  draw?(d: DrawCtx, out: Out, inp: Record<string, any>): void;
  drawBehind?: boolean;
  /** estremi da includere nell'autoscala del grafico principale */
  scaleRange?(out: Out, from: number, to: number): [number, number] | null;
}
