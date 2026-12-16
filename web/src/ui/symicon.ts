/* Icone dei simboli: badge disegnati (nessun logo di terzi) per valute, metalli, indici, materie prime, crypto, azioni. */
export interface IconSpec { t: string; a?: string; b?: string }

const CCY: Record<string, [string, string]> = {
  USD: ['$', '#2E7D5B'], EUR: ['€', '#2F5BB7'], GBP: ['£', '#7A3FA0'], JPY: ['¥', '#B23A48'], CHF: ['₣', '#C0392B'], AUD: ['A$', '#C98A1A'],
  NZD: ['N$', '#1F7A7A'], CAD: ['C$', '#B03030'], SEK: ['kr', '#2A6FB0'], NOK: ['kr', '#9E2B3A'], DKK: ['kr', '#A33'], PLN: ['zł', '#B5424F'],
  HUF: ['Ft', '#3D7A3D'], CZK: ['Kč', '#3A5FA8'], TRY: ['₺', '#C0392B'], ZAR: ['R', '#2E7D5B'], MXN: ['$', '#2E6B3F'], SGD: ['S$', '#B5424F'],
  HKD: ['HK', '#A23A3A'], CNH: ['¥', '#C0392B'], CNY: ['¥', '#C0392B'], THB: ['฿', '#2A4C8C'], INR: ['₹', '#C9761A'], USDT: ['₮', '#26A17B'], USDC: ['$', '#2775CA'],
  FDUSD: ['$', '#3A8F6E'], BTC: ['₿', '#E8901A'], ETH: ['Ξ', '#6C7BD9'],
};
const METAL: Record<string, string> = { XAU: '#E3B341', XAG: '#B9C2CC', XPT: '#9FB4C7', XPD: '#C7B9A8', XCU: '#C8763C' };
const COIN: Record<string, string> = { BTC: '#E8901A', ETH: '#6C7BD9', SOL: '#9C6ADE', BNB: '#E3B341', XRP: '#5A6573', DOGE: '#C9A646', ADA: '#3468D1', PAXG: '#E3B341', XAUT: '#E3B341', LINK: '#3A68D8', LTC: '#A6A9AA', AVAX: '#D8423B', DOT: '#D6377E', TRX: '#D8423B', TON: '#3B8DE0' };
const REGION: Record<string, string> = { USD: '#3FA9F5', EUR: '#5B8CFF', GBP: '#B388FF', JPY: '#FF6B6B', CHF: '#FF6B6B', AUD: '#FFB74D', HKD: '#FF8A65', SGD: '#FF8A65', USDX: '#3FA9F5' };

function hue(s: string) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** HTML di un badge circolare/quadrato (dimensione in px). */
export function symIcon(ic: IconSpec | undefined, size = 26): string {
  const s = size, half = s / 2, f = Math.round(s * 0.42);
  const circle = (bg: string, txt: string, fg = '#fff', fs = f) => `<span class="si" style="width:${s}px;height:${s}px;background:${bg};color:${fg};font-size:${fs}px">${esc(txt)}</span>`;
  if (!ic) return circle('#2B323E', '?');
  switch (ic.t) {
    case 'fx': {
      const a = CCY[ic.a || ''] || [ic.a?.slice(0, 1) || '?', `hsl(${hue(ic.a || '')} 45% 40%)`], b = CCY[ic.b || ''] || [ic.b?.slice(0, 1) || '?', `hsl(${hue(ic.b || '')} 45% 40%)`];
      const sm = Math.round(s * 0.72), fs = Math.round(sm * 0.46);
      return `<span class="si-pair" style="width:${s}px;height:${s}px"><span class="si" style="width:${sm}px;height:${sm}px;background:${a[1]};font-size:${fs}px;left:0;top:0">${esc(a[0])}</span><span class="si" style="width:${sm}px;height:${sm}px;background:${b[1]};font-size:${fs}px;right:0;bottom:0">${esc(b[0])}</span></span>`;
    }
    case 'metal': {
      const c = METAL[ic.a || ''] || '#B9C2CC';
      return `<span class="si" style="width:${s}px;height:${s}px;background:radial-gradient(circle at 35% 30%, #fff8 0, ${c} 45%, ${c} 100%);color:#111;font-size:${Math.round(s * 0.3)}px;font-weight:800">${esc((ic.a || '').replace('X', ''))}</span>`;
    }
    case 'index': {
      const reg = (ic.a || '').match(/USD|EUR|GBP|JPY|CHF|AUD|HKD|SGD/)?.[0] || 'USDX';
      const c = REGION[reg] || '#3FA9F5';
      return `<span class="si" style="width:${s}px;height:${s}px;background:${c}22;border:1px solid ${c}88"><svg width="${s * 0.62}" height="${s * 0.62}" viewBox="0 0 16 16"><polyline points="1,12 5,8 8,10 12,4 15,6" fill="none" stroke="${c}" stroke-width="1.8" stroke-linejoin="round"/></svg></span>`;
    }
    case 'commodity': {
      const a = ic.a || '';
      const c = /WTI|BCO|OIL|BRENT/.test(a) ? '#8D6E63' : /GAS/.test(a) ? '#4FC3F7' : /XCU|COPPER/.test(a) ? '#C8763C' : '#9CCC65';
      const glyph = /WTI|BCO|OIL|BRENT/.test(a) ? '<rect x="4" y="2" width="8" height="12" rx="2" fill="none" stroke="%C%" stroke-width="1.6"/><line x1="4" y1="6" x2="12" y2="6" stroke="%C%" stroke-width="1.4"/><line x1="4" y1="10" x2="12" y2="10" stroke="%C%" stroke-width="1.4"/>'
        : /GAS/.test(a) ? '<path d="M8 1 C10 5 13 7 12 11 C11 14 5 14 4 11 C3 8 6 7 8 1Z" fill="none" stroke="%C%" stroke-width="1.6"/>'
          : '<path d="M8 15 V4 M8 6 C5 6 4 4 4 2 C6 2 8 3 8 6 M8 9 C11 9 12 7 12 5 C10 5 8 6 8 9" fill="none" stroke="%C%" stroke-width="1.5"/>';
      return `<span class="si" style="width:${s}px;height:${s}px;background:${c}22;border:1px solid ${c}88"><svg width="${s * 0.62}" height="${s * 0.62}" viewBox="0 0 16 16">${glyph.replace(/%C%/g, c)}</svg></span>`;
    }
    case 'bond': return circle('#37474F', '%', '#B0BEC5');
    case 'macro': return `<span class="si" style="width:${s}px;height:${s}px;background:#FF9F1C22;border:1px solid #FF9F1C88"><svg width="${s * 0.62}" height="${s * 0.62}" viewBox="0 0 16 16"><path d="M1 9 C3 3 5 3 7 8 S11 13 15 5" fill="none" stroke="#FF9F1C" stroke-width="1.7"/></svg></span>`;
    case 'coin': {
      const a = ic.a || '?', c = COIN[a] || `hsl(${hue(a)} 55% 42%)`;
      const txt = CCY[a]?.[0] && a.length <= 3 && ['BTC', 'ETH', 'USDT', 'USDC'].includes(a) ? CCY[a][0] : a.slice(0, a.length > 4 ? 3 : 4);
      return circle(c, txt, '#fff', txt.length > 2 ? Math.round(s * 0.3) : f);
    }
    case 'tick': {
      const a = ic.a || '?';
      return `<span class="si sq" style="width:${s}px;height:${s}px;background:hsl(${hue(a)} 30% 24%);color:hsl(${hue(a)} 70% 78%);font-size:${a.length > 3 ? Math.round(s * 0.28) : Math.round(s * 0.34)}px">${esc(a.slice(0, 4))}</span>`;
    }
    default: return circle('#2B323E', (ic.a || '?').slice(0, 2));
  }
}

/** Icona per categoria (chip dei filtri). */
export function catIcon(cat: string, size = 14): string {
  const map: Record<string, IconSpec> = { fx: { t: 'fx', a: 'EUR', b: 'USD' }, metal: { t: 'metal', a: 'XAU' }, index: { t: 'index', a: 'USD' }, commodity: { t: 'commodity', a: 'WTICO' },
    bond: { t: 'bond' }, crypto: { t: 'coin', a: 'BTC' }, perp: { t: 'coin', a: 'ETH' }, stock: { t: 'tick', a: 'A' }, etf: { t: 'tick', a: 'E' }, macro: { t: 'macro' } };
  return map[cat] ? symIcon(map[cat], size) : '';
}
