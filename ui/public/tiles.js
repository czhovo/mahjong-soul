// Authentic Official Mahjong Soul High-Res PNG Tile Renderer (37 tiles)

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const HONOR_CN = {'1': '东', '2': '南', '3': '西', '4': '北', '5': '白', '6': '发', '7': '中'};
const VALID_TILE_RE = /^(?:[WBT][0-9]|Z[1-7])$/;

export const ACTION_LABELS = Object.freeze({
  PLAY: '打出',
  LIZHI: '立直',
  PASS: '过',
  CHI: '吃',
  PENG: '碰',
  GANG: '明杠',
  ANGANG: '暗杠',
  BUGANG: '加杠',
  HU: '和牌',
  KITA: '拔北',
  DRAW: '摸牌',
});

export function tileCodeToChinese(code = '') {
  if (!code) return '未知';
  if (/^Z[1-7]$/.test(code)) return HONOR_CN[code[1]];
  if (/^[WBT][0-9]$/.test(code)) {
    const suit = {W: '万', B: '筒', T: '条'}[code[0]];
    return (code[1] === '0' ? '赤五' : CN_DIGITS[Number(code[1])]) + suit;
  }
  return code;
}

export function formatActionResponse(response = '') {
  const parts = String(response ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '—';
  const [kind, ...args] = parts;
  const label = ACTION_LABELS[kind] ?? kind;
  if ((kind === 'CHI' || kind === 'PENG') && args.length === 4) {
    return `${label} ${args.slice(0, 3).map(tileCodeToChinese).join(' ')} → 打 ${tileCodeToChinese(args[3])}`;
  }
  if (!args.length) return label;
  return `${label} ${args.map(tileCodeToChinese).join(' ')}`;
}

export function renderTileHtml(
  code,
  {size = 'md', highlight = false, gap = false, rotated = false, riichi = false, dimmed = false, dora = false, title = '', badge = '', badgeTone = 'accent'} = {},
) {
  const safeCode = String(code ?? '').trim();
  const cn = tileCodeToChinese(safeCode);
  const classes = ['mj-tile', `mj-tile--${size}`];
  if (highlight) classes.push('is-highlight');
  if (gap) classes.push('has-gap');
  if (rotated) classes.push('is-rotated');
  if (riichi) classes.push('is-riichi-tile');
  if (dimmed) classes.push('is-tsumogiri');
  if (dora) classes.push('is-dora');
  const isRedFive = /^[WBT]0$/.test(safeCode);
  if (isRedFive) classes.push('is-aka');

  const tip = String(title || cn)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

  const inner = VALID_TILE_RE.test(safeCode)
    ? `<img class="tile-img" src="/assets/tiles/${safeCode}.png" alt="${tip}" draggable="false" decoding="async" />`
    : `<span class="tile-unknown">?</span>`;

  const badgeHtml = badge
    ? `<span class="tile-marker is-${badgeTone}">${String(badge).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</span>`
    : '';

  return `<span class="${classes.join(' ')}" data-tile="${safeCode}" title="${tip}" aria-label="${tip}">${badgeHtml}${inner}</span>`;
}

export function renderTileListHtml(codes = [], opts = {}) {
  if (!Array.isArray(codes) || !codes.length) return '';
  return codes.map((c, idx) => {
    const isMarked = Number.isInteger(opts.highlightIndex) && idx === opts.highlightIndex;
    return renderTileHtml(c, {
      ...opts,
      highlight: Boolean(opts.highlight) || isMarked,
      badge: isMarked ? (opts.highlightBadge || '') : '',
      badgeTone: isMarked ? (opts.highlightBadgeTone || 'accent') : 'accent',
      gap: Boolean(opts.separateLast && idx === codes.length - 1),
    });
  }).join('');
}
