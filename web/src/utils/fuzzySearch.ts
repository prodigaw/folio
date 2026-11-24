import type { AggregatedPosition, SymbolSearchItem } from '../types/api';

// Compact client-side bilingual/pinyin hints for 0ms instant filtering before server /api/v1/search arrives.
const QUICK_ALIASES: Record<string, string[]> = {
  IQ: ['爱奇艺', 'aiqiyi', 'aqy', 'iqiyi', '奇艺'],
  BABA: ['阿里巴巴', '阿里', 'alibaba', 'albb', '淘宝', '天猫'],
  PDD: ['拼多多', 'pinduoduo', 'pdd', '拼夕夕', 'temu'],
  JD: ['京东', 'jingdong'],
  BIDU: ['百度', 'baidu', 'bd'],
  BILI: ['哔哩哔哩', 'bilibili', 'blbl', 'b站', '小破站'],
  NTES: ['网易', 'wangyi', 'netease'],
  NIO: ['蔚来', 'weilai', 'wl'],
  LI: ['理想', '理想汽车', 'lixiang', 'lx'],
  XPEV: ['小鹏', '小鹏汽车', 'xiaopeng', 'xp'],
  TCOM: ['携程', 'xiecheng', 'trip'],
  FUTU: ['富途', '富途控股', 'futu', 'moomoo'],
  TIGR: ['老虎', '老虎证券', 'laohu'],
  LKNCY: ['瑞幸', '瑞幸咖啡', 'ruixing', 'luckin'],
  MNSO: ['名创优品', '名创', 'miniso'],
  NVDA: ['英伟达', 'yingweida', 'ywd', 'nvidia'],
  AAPL: ['苹果', 'pingguo', 'pg', 'apple'],
  MSFT: ['微软', 'weiruan', 'wr', 'microsoft'],
  GOOGL: ['谷歌', 'guge', 'gg', 'google', 'alphabet'],
  GOOG: ['谷歌', 'guge', 'gg', 'google', 'alphabet'],
  AMZN: ['亚马逊', 'yamaxun', 'ymx', 'amazon'],
  META: ['脸书', '元宇宙', 'facebook', 'fb'],
  TSLA: ['特斯拉', 'tesila', 'tsl', 'tesla'],
  AMD: ['超威', '超威半导体', 'chaowei'],
  AVGO: ['博通', 'botong', 'broadcom'],
  TSM: ['台积电', 'taijidian', 'tjd', 'tsmc'],
  ASML: ['阿斯麦', 'asimai', '光刻机'],
  NFLX: ['奈飞', '网飞', 'naifei', 'netflix'],
  COST: ['好市多', '开市客', 'haoshiduo', 'costco'],
  LLY: ['礼来', 'lilai', '减肥药'],
  'BRK.B': ['伯克希尔', '巴菲特', 'bokexier', 'brkb'],
  VOO: ['标普500', '标普', 'biaopu', 'bp500', 'sp500'],
  SPY: ['标普500', '标普', 'biaopu', 'bp500', 'sp500'],
  QQQ: ['纳指100', '纳指', '纳斯达克', 'nazhi', 'nz100'],
  SCHD: ['红利', '高股息', '股息', 'hongli', 'guxi'],
  SGOV: ['短债', '美债', '国债', 'duanzhai', 'meizhai'],
  TLT: ['长债', '美债', 'changzhai', 'meizhai'],
  GLD: ['黄金', 'huangjin', 'gold'],
  IBIT: ['比特币', 'bitebi', 'btc', 'bitcoin'],
  KWEB: ['中概互联', '中概', 'zhonggai', 'zghl'],
  SOXX: ['半导体', '芯片', 'bandaoti'],
  SMH: ['半导体', '芯片', 'bandaoti'],
};

function stripSep(s: string): string {
  return s.toLowerCase().replace(/[\s._\-/,]+/g, '');
}

function isSubsequence(needle: string, haystack: string): boolean {
  if (!needle || needle.length > haystack.length) return false;
  let ni = 0;
  let first = -1;
  let last = -1;
  for (let hi = 0; hi < haystack.length; hi++) {
    if (haystack[hi] === needle[ni]) {
      if (first < 0) first = hi;
      last = hi;
      ni++;
      if (ni === needle.length) break;
    }
  }
  if (ni < needle.length) return false;
  return last - first + 1 <= needle.length * 3 + 2;
}

function editDistanceAtMost(a: string, b: string, maxDist: number): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  let prev2 = new Array<number>(lb + 1).fill(0);
  let prev = Array.from({ length: lb + 1 }, (_, i) => i);
  let curr = new Array<number>(lb + 1);
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prev2[j - 2] + 1);
      }
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev2;
    prev2 = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[lb];
}

export function fuzzyMatchScore(
  query: string,
  symbol: string,
  cnName = '',
  enName = '',
  extraTerms: string[] = []
): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;

  const sym = symbol.trim().toLowerCase();
  const cn = cnName.trim().toLowerCase();
  const en = enName.trim().toLowerCase();
  const qCompact = stripSep(q);
  const symCompact = stripSep(sym);
  const aliases = [...(QUICK_ALIASES[symbol.toUpperCase()] ?? []), ...extraTerms];

  let best = 0;
  const set = (v: number) => {
    if (v > best) best = v;
  };

  if (q === sym || (qCompact && qCompact === symCompact)) set(1000);
  if (cn && q === cn) set(960);
  if (en && q === en) set(930);

  for (const rawAl of aliases) {
    const al = rawAl.toLowerCase().trim();
    if (!al) continue;
    if (q === al) set(940);
    else if (al.startsWith(q)) set(860);
    else if (al.includes(q)) set(790);
  }

  if (sym.startsWith(q)) set(890 - Math.min(40, Math.max(0, sym.length - q.length)));
  if (cn) {
    if (cn.startsWith(q)) set(880);
    else if (cn.includes(q)) set(820);
  }
  if (en) {
    if (en.startsWith(q)) set(810);
    else if (en.includes(q)) set(740);
  }
  if (q.length >= 2 && sym.includes(q)) set(760);

  // Multi-token match
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    const corpus = [sym, cn, en, ...aliases].join(' ').toLowerCase();
    if (tokens.every((t) => corpus.includes(t))) set(800);
  }

  // Ordered subsequence fuzzy match (e.g. 爱艺 -> 爱奇艺, nvd -> nvda)
  if (qCompact.length >= 2) {
    if (isSubsequence(qCompact, symCompact)) set(640);
    if (cn && isSubsequence(qCompact, stripSep(cn))) set(660);
    for (const rawAl of aliases) {
      if (isSubsequence(qCompact, stripSep(rawAl))) set(630);
    }
    if (qCompact.length >= 3 && en && isSubsequence(qCompact, stripSep(en))) set(560);
  }

  // Typo tolerance (Levenshtein 1..2)
  if (qCompact.length >= 3) {
    const maxDist = qCompact.length >= 6 ? 2 : 1;
    const checkTypo = (target: string, base: number) => {
      const t = stripSep(target);
      if (t.length < 2) return;
      const d = editDistanceAtMost(qCompact, t, maxDist);
      if (d <= maxDist) set(base - d * 70);
    };
    checkTypo(sym, 670);
    if (cn) checkTypo(cn, 680);
    for (const al of aliases) checkTypo(al, 650);
    for (const w of en.split(/[^a-z0-9\u4e00-\u9fff]+/i)) {
      if (w.length >= 3) checkTypo(w, 610);
    }
  }

  return best;
}

export function matchesPositionFuzzy(p: AggregatedPosition, query: string): boolean {
  if (!query.trim()) return true;
  const extra = p.fund?.sector ? [String(p.fund.sector)] : [];
  return fuzzyMatchScore(query, p.symbol, p.cn_name || '', p.description || '', extra) > 0;
}

export function localPositionSearch(positions: AggregatedPosition[], query: string, limit = 8): SymbolSearchItem[] {
  const q = query.trim();
  const scored: SymbolSearchItem[] = [];
  for (const p of positions) {
    const extra = p.fund?.sector ? [String(p.fund.sector)] : [];
    const sc = q ? fuzzyMatchScore(q, p.symbol, p.cn_name || '', p.description || '', extra) : 800;
    if (sc > 0) {
      scored.push({
        symbol: p.symbol,
        name: p.description,
        cn_name: p.cn_name || undefined,
        asset_type: p.asset_type || 'EQUITY',
        source: 'portfolio',
        in_portfolio: true,
        last_price: p.last_price,
        day_change_pct: p.day_change_pct,
        score: sc + 30,
      });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
  return scored.slice(0, limit);
}

export function isValidTickerSyntax(raw: string): boolean {
  return /^[A-Z][A-Z0-9.-]{0,9}$/.test(raw.trim().toUpperCase());
}
