export interface ChartTheme {
  bg: string; grid: string; text: string; text2: string; text3: string; axisBg: string; border: string;
  up: string; down: string; upWick: string; downWick: string; neutral: string;
  cross: string; crossLabel: string; crossLabelText: string; accent: string; warn: string;
  volUp: string; volDown: string; sel: string; watermark: boolean;
  palette: string[];
}

export const THEMES: Record<string, ChartTheme> = {
  // Terminal: nero puro, colori di mercato saturi, accento ambra (default)
  terminal: {
    bg: '#000000', grid: '#0C0F13', text: '#D9DEE5', text2: '#8B95A4', text3: '#4E5766', axisBg: '#000000', border: '#1A1F27',
    up: '#1FD286', down: '#FF3D57', upWick: '#1FD286', downWick: '#FF3D57', neutral: '#8B95A4',
    cross: 'rgba(139,149,164,0.5)', crossLabel: '#FF9F1C', crossLabelText: '#000000', accent: '#FF9F1C', warn: '#FFB020',
    volUp: 'rgba(31,210,134,0.42)', volDown: 'rgba(255,61,87,0.42)', sel: '#FF9F1C', watermark: false,
    palette: ['#3FA9F5', '#FF9F1C', '#B388FF', '#00E5D4', '#FF6FB5', '#C6F432', '#FF7A3D', '#D9DEE5'],
  },
  graphite: {
    bg: '#0B0D10', grid: '#14181D', text: '#E6E8EB', text2: '#9AA3AF', text3: '#5C6573', axisBg: '#0B0D10', border: '#232833',
    up: '#2BB673', down: '#E5484D', upWick: '#2BB673', downWick: '#E5484D', neutral: '#8B95A5',
    cross: 'rgba(154,163,175,0.55)', crossLabel: '#2A303B', crossLabelText: '#E6E8EB', accent: '#5B8CFF', warn: '#F5A524',
    volUp: 'rgba(43,182,115,0.38)', volDown: 'rgba(229,72,77,0.38)', sel: '#5B8CFF', watermark: true,
    palette: ['#5B8CFF', '#F5A524', '#B07CFF', '#22C3D6', '#FF7AB6', '#9BD35A', '#FF8F4A', '#E6E8EB'],
  },
};

export const FONT = '10.5px "Inter", "Segoe UI", system-ui, sans-serif';
export const MONO = '10.5px "JetBrains Mono", "Cascadia Mono", Consolas, monospace';
