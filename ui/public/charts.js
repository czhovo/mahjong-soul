// =========================================================================
// 听风执牌 · Interactive SVG Visualization Suite
// Cumulative PT Curve, Rolling Avg Rank, Interactive Rank Donut,
// Daily PT Rhythm Bars, & Replay Turning-Point Sparkline
// =========================================================================

let uidCounter = 1;
const nextUid = prefix => `${prefix}-${uidCounter++}`;

function computeNiceTicks(rawMin, rawMax, targetTicks = 4) {
  let lo = rawMin;
  let hi = rawMax;
  if (lo === hi) {
    lo -= 20;
    hi += 20;
  }
  const span = hi - lo;
  const roughStep = span / targetTicks;
  const pow10 = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const frac = roughStep / pow10;
  let niceFrac = 1;
  if (frac <= 1) niceFrac = 1;
  else if (frac <= 2) niceFrac = 2;
  else if (frac <= 2.5) niceFrac = 2.5;
  else if (frac <= 5) niceFrac = 5;
  else niceFrac = 10;
  const step = niceFrac * pow10;
  const minY = Math.floor(lo / step) * step;
  const maxY = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = minY; v <= maxY + step * 0.001; v += step) {
    ticks.push(Math.round(v));
  }
  return {minY, maxY, ticks};
}

export function renderPtChart(container, series = []) {
  if (!container) return;
  if (!Array.isArray(series) || series.length === 0) {
    container.innerHTML = `
      <div class="empty-block compact">
        <p class="empty-title">暂无 PT 趋势数据</p>
      </div>`;
    return;
  }

  const width = 680;
  const height = 240;
  const pad = {top: 20, right: 22, bottom: 30, left: 54};
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const vals = [0, ...series.map(d => d.cumPt)];
  const {minY, maxY, ticks: tickVals} = computeNiceTicks(Math.min(...vals), Math.max(...vals), 5);

  const xOf = i => (series.length === 1 ? pad.left + plotW / 2 : pad.left + (i / (series.length - 1)) * plotW);
  const yOf = v => pad.top + ((maxY - v) / (maxY - minY)) * plotH;
  const zeroY = yOf(0);
  const ticks = tickVals.map(val => ({val, y: yOf(val)}));

  const points = series.map((d, i) => ({x: xOf(i), y: yOf(d.cumPt), d}));
  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPath = points.length > 1
    ? `${linePath} L${points.at(-1).x.toFixed(1)},${zeroY.toFixed(1)} L${points[0].x.toFixed(1)},${zeroY.toFixed(1)} Z`
    : '';

  // Find peak point for subtle visual callout
  let peakPt = points[0];
  for (const p of points) {
    if (p.d.cumPt > peakPt.d.cumPt) peakPt = p;
  }

  const finalPt = series.at(-1)?.cumPt ?? 0;
  const isPos = finalPt >= 0;
  const strokeColor = isPos ? 'var(--accent)' : 'var(--danger)';
  const gradId = nextUid('pt-grad');
  const showStaticDots = points.length <= 36;

  container.innerHTML = `
    <div class="chart-wrap">
      <svg viewBox="0 0 ${width} ${height}" class="pt-svg" role="img" aria-label="累计 PT 趋势图">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${strokeColor}" stop-opacity="0.28" />
            <stop offset="100%" stop-color="${strokeColor}" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        ${ticks.map(t => `
          <line x1="${pad.left}" y1="${t.y.toFixed(1)}" x2="${width - pad.right}" y2="${t.y.toFixed(1)}" class="${t.val === 0 ? 'chart-zero' : 'chart-grid'}"/>
          <text x="${pad.left - 8}" y="${(t.y + 4).toFixed(1)}" text-anchor="end" class="chart-axis-text">${t.val > 0 ? '+' + t.val : t.val}</text>
        `).join('')}
        ${!tickVals.includes(0) ? `<line x1="${pad.left}" y1="${zeroY.toFixed(1)}" x2="${width - pad.right}" y2="${zeroY.toFixed(1)}" class="chart-zero"/>` : ''}
        ${areaPath ? `<path d="${areaPath}" fill="url(#${gradId})" />` : ''}
        <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" class="chart-line-anim"/>
        ${showStaticDots ? points.map(p => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3" class="chart-dot" fill="${strokeColor}" />`).join('') : ''}
        ${points.length > 3 ? `
          <circle cx="${peakPt.x.toFixed(1)}" cy="${peakPt.y.toFixed(1)}" r="4.2" fill="var(--gold)" stroke="var(--surface)" stroke-width="1.6" />
          <text x="${Math.min(width - pad.right - 22, Math.max(pad.left + 22, peakPt.x)).toFixed(1)}" y="${Math.max(13, peakPt.y - 8).toFixed(1)}" text-anchor="middle" class="chart-peak-tag">峰值 ${peakPt.d.cumPt >= 0 ? '+' + peakPt.d.cumPt : peakPt.d.cumPt}</text>
        ` : ''}
        <line class="chart-crosshair" x1="0" y1="${pad.top}" x2="0" y2="${height - pad.bottom}" hidden />
        <circle class="chart-hover-ring" cx="0" cy="0" r="5.4" fill="var(--surface-elevated)" stroke="${strokeColor}" stroke-width="2.4" hidden />
        <rect class="chart-overlay" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" />
        <text x="${pad.left}" y="${height - 7}" class="chart-axis-text">#1 (${series[0].time.slice(5, 10)})</text>
        <text x="${width - pad.right}" y="${height - 7}" text-anchor="end" class="chart-axis-text">#${series.length} (${series.at(-1).time.slice(5, 10)})</text>
      </svg>
      <div class="chart-tooltip" hidden></div>
    </div>
  `;

  attachInteractiveTooltip(container, {
    svgSel: '.pt-svg',
    width,
    height,
    pad,
    plotW,
    points,
    formatHtml: d => {
      const ptText = d.pt >= 0 ? `+${d.pt}` : `${d.pt}`;
      const cumText = d.cumPt >= 0 ? `+${d.cumPt}` : `${d.cumPt}`;
      return `
        <div class="tt-head">第 ${d.index} 场 · ${d.game === 'sanma' ? '三麻' : '四麻'} · 第${d.rank ?? '?'}名</div>
        <div class="tt-meta">${d.time}</div>
        <div class="tt-vals">单场 <strong>${ptText}</strong> · 累计 <strong>${cumText}</strong>${d.points != null ? ` · ${d.points.toLocaleString('zh-CN')}点` : ''}</div>
      `;
    },
  });
}

export function renderRollingRankChart(container, series = [], players = 4) {
  if (!container) return;
  if (!Array.isArray(series) || series.length === 0) {
    container.innerHTML = `<div class="empty-block compact"><p class="empty-title">暂无顺位走势数据</p></div>`;
    return;
  }

  const width = 680;
  const height = 240;
  const pad = {top: 20, right: 22, bottom: 30, left: 54};
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const minRank = 1;
  const maxRank = players === 3 ? 3 : 4;
  const midRank = players === 3 ? 2 : 2.5;
  const tickVals = players === 3 ? [1, 1.5, 2, 2.5, 3] : [1, 1.75, 2.5, 3.25, 4];

  const xOf = i => (series.length === 1 ? pad.left + plotW / 2 : pad.left + (i / (series.length - 1)) * plotW);
  // Inverted Y: Rank 1 at top, Rank 4/3 at bottom
  const yOf = r => pad.top + ((r - minRank) / (maxRank - minRank)) * plotH;

  const points = series.map((d, i) => ({x: xOf(i), y: yOf(d.rollingAvg), d}));
  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const gradId = nextUid('rank-grad');
  const areaPath = points.length > 1
    ? `${linePath} L${points.at(-1).x.toFixed(1)},${(height - pad.bottom).toFixed(1)} L${points[0].x.toFixed(1)},${(height - pad.bottom).toFixed(1)} Z`
    : '';

  container.innerHTML = `
    <div class="chart-wrap">
      <svg viewBox="0 0 ${width} ${height}" class="pt-svg" role="img" aria-label="10场滚动平均顺位走势">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--gold)" stop-opacity="0.28" />
            <stop offset="100%" stop-color="var(--gold)" stop-opacity="0.02" />
          </linearGradient>
        </defs>
        ${tickVals.map(val => {
          const y = yOf(val);
          return `
            <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" class="${val === midRank ? 'chart-zero' : 'chart-grid'}"/>
            <text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="chart-axis-text">${val.toFixed(val % 1 === 0 ? 1 : 2)}</text>
          `;
        }).join('')}
        ${areaPath ? `<path d="${areaPath}" fill="url(#${gradId})" />` : ''}
        <path d="${linePath}" fill="none" stroke="var(--gold)" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" class="chart-line-anim"/>
        <line class="chart-crosshair" x1="0" y1="${pad.top}" x2="0" y2="${height - pad.bottom}" hidden />
        <circle class="chart-hover-ring" cx="0" cy="0" r="5.4" fill="var(--surface-elevated)" stroke="var(--gold)" stroke-width="2.4" hidden />
        <rect class="chart-overlay" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" />
        <text x="${pad.left}" y="${height - 7}" class="chart-axis-text">#1 (${series[0].time.slice(5, 10)})</text>
        <text x="${width - pad.right}" y="${height - 7}" text-anchor="end" class="chart-axis-text">近10场均值 · #${series.length}</text>
      </svg>
      <div class="chart-tooltip" hidden></div>
    </div>
  `;

  attachInteractiveTooltip(container, {
    svgSel: '.pt-svg',
    width,
    height,
    pad,
    plotW,
    points,
    formatHtml: d => `
      <div class="tt-head">第 ${d.index} 场 · 本场第 ${d.rank} 名</div>
      <div class="tt-meta">${d.time}</div>
      <div class="tt-vals">近10场滚动均顺 <strong>${d.rollingAvg.toFixed(2)}</strong></div>
    `,
  });
}

function attachInteractiveTooltip(container, {svgSel, width, height, pad, plotW, points, formatHtml}) {
  const svg = container.querySelector(svgSel);
  const overlay = container.querySelector('.chart-overlay');
  const crosshair = container.querySelector('.chart-crosshair');
  const hoverRing = container.querySelector('.chart-hover-ring');
  const tooltip = container.querySelector('.chart-tooltip');
  const wrap = container.querySelector('.chart-wrap');
  if (!svg || !overlay) return;

  const showAtEvent = e => {
    const svgRect = svg.getBoundingClientRect();
    if (!svgRect.width || !points.length) return;
    const svgX = ((e.clientX - svgRect.left) / svgRect.width) * width;
    let p = points[0];
    let bestDist = Math.abs(p.x - svgX);
    for (let i = 1; i < points.length; i++) {
      const dist = Math.abs(points[i].x - svgX);
      if (dist < bestDist) {
        bestDist = dist;
        p = points[i];
      }
    }
    if (!p) return;

    crosshair.setAttribute('x1', p.x.toFixed(1));
    crosshair.setAttribute('x2', p.x.toFixed(1));
    crosshair.hidden = false;
    hoverRing.setAttribute('cx', p.x.toFixed(1));
    hoverRing.setAttribute('cy', p.y.toFixed(1));
    hoverRing.hidden = false;

    tooltip.innerHTML = formatHtml(p.d);
    tooltip.hidden = false;
    const wrapRect = wrap.getBoundingClientRect();
    const px = (p.x / width) * wrapRect.width;
    const py = (p.y / height) * wrapRect.height;
    const ttW = tooltip.offsetWidth || 200;
    const left = px + 14 + ttW > wrapRect.width ? Math.max(8, px - ttW - 14) : Math.max(8, px + 14);
    const top = Math.max(8, Math.min(wrapRect.height - 78, py - 34));
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  };

  overlay.addEventListener('mousemove', showAtEvent);
  overlay.addEventListener('mouseenter', showAtEvent);
  overlay.addEventListener('mouseleave', () => {
    crosshair.hidden = true;
    hoverRing.hidden = true;
    tooltip.hidden = true;
  });
}

export function renderRankDistribution(container, rankCounts = [], total = 0, players = 4, avgRank = null) {
  if (!container) return;
  if (!total || !rankCounts.length) {
    container.innerHTML = `<div class="empty-block compact"><p class="empty-desc">暂无顺位分布数据</p></div>`;
    return;
  }
  const labels = ['一位', '二位', '三位', '四位'];
  const colors = players === 3
    ? ['var(--accent)', 'var(--info)', 'var(--danger)']
    : ['var(--accent)', 'var(--info)', 'var(--warning)', 'var(--danger)'];
  const pcts = rankCounts.map(c => (total ? (c / total) * 100 : 0));

  const size = 160;
  const cx = size / 2;
  const cy = size / 2;
  const r = 58;
  const strokeW = 19;
  const C = 2 * Math.PI * r;
  const nonZero = rankCounts.filter(c => c > 0).length;
  const gapPx = nonZero > 1 ? 2.8 : 0;

  let offset = 0;
  const arcs = rankCounts.map((count, idx) => {
    const frac = total ? count / total : 0;
    const rawLen = frac * C;
    const segLen = Math.max(0, rawLen - gapPx);
    const dashArray = `${segLen.toFixed(2)} ${(C - segLen).toFixed(2)}`;
    const dashOffset = (-offset - gapPx / 2).toFixed(2);
    offset += rawLen;
    if (count <= 0) return '';
    return `
      <circle
        cx="${cx}" cy="${cy}" r="${r}"
        fill="none"
        stroke="${colors[idx] ?? 'var(--text-muted)'}"
        stroke-width="${strokeW}"
        stroke-dasharray="${dashArray}"
        stroke-dashoffset="${dashOffset}"
        class="donut-seg"
        data-rank-idx="${idx}"
      >
        <title>${labels[idx] ?? `第${idx + 1}位`}：${pcts[idx].toFixed(1)}% (${count} 场)</title>
      </circle>
    `;
  }).join('');

  const defaultVal = avgRank != null ? String(avgRank) : String(total);
  const defaultSub = avgRank != null ? '平均顺位' : '有效场次';

  container.innerHTML = `
    <div class="donut-layout">
      <div class="donut-svg-wrap">
        <svg viewBox="0 0 ${size} ${size}" class="donut-svg" role="img" aria-label="顺位分布环形图">
          <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--surface-subtle)" stroke-width="${strokeW}" />
          <g transform="rotate(-90 ${cx} ${cy})">${arcs}</g>
        </svg>
        <div class="donut-center tabular-nums">
          <strong class="donut-center-val">${defaultVal}</strong>
          <span class="donut-center-sub">${defaultSub}</span>
        </div>
      </div>
      <div class="donut-legend">
        ${rankCounts.map((count, idx) => `
          <div class="donut-legend-row" data-rank-idx="${idx}">
            <span class="donut-dot" style="background:${colors[idx] ?? 'var(--text-muted)'}"></span>
            <span class="donut-lbl">${labels[idx] ?? `第${idx + 1}位`}</span>
            <span class="donut-val tabular-nums">${pcts[idx].toFixed(1)}% <small>(${count})</small></span>
          </div>
        `).join('')}
      </div>
    </div>
  `;

  const centerVal = container.querySelector('.donut-center-val');
  const centerSub = container.querySelector('.donut-center-sub');
  const setHover = idx => {
    container.querySelectorAll('.donut-seg').forEach(seg => {
      seg.classList.toggle('is-active', Number(seg.dataset.rankIdx) === idx);
    });
    container.querySelectorAll('.donut-legend-row').forEach(row => {
      row.classList.toggle('is-active', Number(row.dataset.rankIdx) === idx);
    });
    if (idx === null) {
      centerVal.textContent = defaultVal;
      centerSub.textContent = defaultSub;
    } else {
      centerVal.textContent = `${pcts[idx].toFixed(1)}%`;
      centerSub.textContent = `${labels[idx]} · ${rankCounts[idx]}场`;
    }
  };

  container.querySelectorAll('[data-rank-idx]').forEach(el => {
    const idx = Number(el.dataset.rankIdx);
    el.addEventListener('mouseenter', () => setHover(idx));
    el.addEventListener('mouseleave', () => setHover(null));
  });
}

export function renderDailyPtChart(container, dailySeries = []) {
  if (!container) return;
  if (!Array.isArray(dailySeries) || dailySeries.length === 0) {
    container.innerHTML = `<div class="empty-block compact"><p class="empty-desc">暂无每日 PT 统计</p></div>`;
    return;
  }
  const width = 680;
  const height = 148;
  const pad = {top: 16, right: 16, bottom: 24, left: 46};
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxAbs = Math.max(20, ...dailySeries.map(d => Math.abs(d.pt || 0)));
  const zeroY = pad.top + plotH / 2;
  const slotW = plotW / dailySeries.length;
  const barW = Math.max(8, Math.min(24, slotW * 0.62));

  container.innerHTML = `
    <div class="chart-wrap">
      <svg viewBox="0 0 ${width} ${height}" class="daily-svg" role="img" aria-label="每日净 PT 柱状图">
        <line x1="${pad.left}" y1="${zeroY.toFixed(1)}" x2="${width - pad.right}" y2="${zeroY.toFixed(1)}" class="chart-zero" />
        <text x="${pad.left - 6}" y="${pad.top + 4}" text-anchor="end" class="chart-axis-text">+${maxAbs}</text>
        <text x="${pad.left - 6}" y="${zeroY + 4}" text-anchor="end" class="chart-axis-text">0</text>
        <text x="${pad.left - 6}" y="${height - pad.bottom + 2}" text-anchor="end" class="chart-axis-text">-${maxAbs}</text>
        ${dailySeries.map((d, i) => {
          const cx = pad.left + i * slotW + slotW / 2;
          const h = Math.max(2.5, (Math.abs(d.pt) / maxAbs) * (plotH / 2 - 4));
          const isPos = d.pt >= 0;
          const y = isPos ? zeroY - h : zeroY;
          const fill = isPos ? 'var(--accent)' : 'var(--danger)';
          const showLbl = dailySeries.length <= 10 || i === 0 || i === dailySeries.length - 1 || i % Math.ceil(dailySeries.length / 7) === 0;
          return `
            <g class="daily-bar-group">
              <rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${fill}" opacity="0.86">
                <title>${d.date} · ${d.count}场 (${d.firsts}一位) · 净PT ${d.pt >= 0 ? '+' + d.pt : d.pt}</title>
              </rect>
              ${showLbl ? `<text x="${cx.toFixed(1)}" y="${height - 6}" text-anchor="middle" class="chart-axis-text">${d.date.slice(5)}</text>` : ''}
            </g>
          `;
        }).join('')}
      </svg>
    </div>
  `;
}

export function renderReplaySparkline(container, decisions = [], activeIdx = 0, onSelect = null) {
  if (!container) return;
  if (!Array.isArray(decisions) || decisions.length < 2) {
    container.innerHTML = '';
    return;
  }

  const width = 760;
  const height = 92;
  const pad = {top: 14, right: 16, bottom: 20, left: 38};
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxWin = Math.max(25, ...decisions.map(d => d.metrics?.pWin ?? 0));
  const maxRon = Math.max(10, ...decisions.map(d => d.metrics?.pRon ?? 0));
  const maxY = Math.max(maxWin, maxRon);

  const xOf = i => pad.left + (i / (decisions.length - 1)) * plotW;
  const yOf = v => pad.top + ((maxY - Math.max(0, v || 0)) / maxY) * plotH;

  const winPts = decisions.map((d, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(d.metrics?.pWin ?? 0).toFixed(1)}`).join(' ');
  const ronPts = decisions.map((d, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(d.metrics?.pRon ?? 0).toFixed(1)}`).join(' ');
  const curX = xOf(Math.max(0, Math.min(activeIdx, decisions.length - 1)));

  container.innerHTML = `
    <div class="sparkline-head">
      <span class="sparkline-legend"><i class="dot-win"></i>和牌率</span>
      <span class="sparkline-legend"><i class="dot-ron"></i>放铳率</span>
      <span class="sparkline-hint">点击节点跳转至对应巡目</span>
    </div>
    <svg viewBox="0 0 ${width} ${height}" class="replay-spark-svg" role="img" aria-label="整局胜率与放铳率曲线">
      <line x1="${pad.left}" y1="${pad.top}" x2="${width - pad.right}" y2="${pad.top}" class="chart-grid" />
      <line x1="${pad.left}" y1="${pad.top + plotH}" x2="${width - pad.right}" y2="${pad.top + plotH}" class="chart-zero" />
      <text x="${pad.left - 6}" y="${pad.top + 4}" text-anchor="end" class="chart-axis-text">${Math.round(maxY)}%</text>
      <text x="${pad.left - 6}" y="${pad.top + plotH + 4}" text-anchor="end" class="chart-axis-text">0%</text>
      <line x1="${curX.toFixed(1)}" y1="${pad.top - 4}" x2="${curX.toFixed(1)}" y2="${pad.top + plotH + 2}" class="spark-cursor" />
      <path d="${winPts}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
      <path d="${ronPts}" fill="none" stroke="var(--danger)" stroke-width="1.8" stroke-dasharray="4 3" stroke-linejoin="round" stroke-linecap="round" />
      ${decisions.map((d, i) => {
        const cx = xOf(i);
        const cy = yOf(d.metrics?.pWin ?? 0);
        const isActive = i === activeIdx;
        const isRiichi = String(d.response || '').startsWith('LIZHI');
        const isCall = /^(CHI|PENG|GANG|ANGANG)/.test(String(d.response || ''));
        return `
          <g class="spark-node ${isActive ? 'is-active' : ''}" data-spark-idx="${i}">
            <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${isActive ? 5.2 : isRiichi || isCall ? 4.2 : 3}" fill="${isRiichi ? 'var(--danger)' : isCall ? 'var(--gold)' : 'var(--accent)'}" stroke="var(--surface)" stroke-width="1.5">
              <title>#${d.index} ${d.response} · 和牌率 ${d.metrics?.pWin ?? '—'}% · 放铳率 ${d.metrics?.pRon ?? '—'}%</title>
            </circle>
            <rect x="${(cx - 10).toFixed(1)}" y="${pad.top}" width="20" height="${plotH}" fill="transparent" />
          </g>
        `;
      }).join('')}
      <text x="${pad.left}" y="${height - 4}" class="chart-axis-text">#1</text>
      <text x="${width - pad.right}" y="${height - 4}" text-anchor="end" class="chart-axis-text">#${decisions.length}</text>
    </svg>
  `;

  if (typeof onSelect === 'function') {
    container.querySelectorAll('[data-spark-idx]').forEach(g => {
      g.addEventListener('click', () => onSelect(Number(g.dataset.sparkIdx)));
    });
  }
}

function buildSmoothPath(pts) {
  if (!pts.length) return '';
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  if (pts.length === 2) {
    return `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)} L${pts[1].x.toFixed(1)},${pts[1].y.toFixed(1)}`;
  }
  // Fritsch-Carlson monotone cubic spline: silky smooth without overshoot
  const n = pts.length;
  const dx = [];
  const dy = [];
  const slopes = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(Math.max(0.001, pts[i + 1].x - pts[i].x));
    dy.push(pts[i + 1].y - pts[i].y);
    slopes.push(dy[i] / dx[i]);
  }
  const tangents = new Array(n).fill(0);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / slopes[i - 1] + w2 / slopes[i]);
    }
  }
  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    const cp1x = pts[i].x + h;
    const cp1y = pts[i].y + tangents[i] * h;
    const cp2x = pts[i + 1].x - h;
    const cp2y = pts[i + 1].y - tangents[i + 1] * h;
    d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${pts[i + 1].x.toFixed(1)},${pts[i + 1].y.toFixed(1)}`;
  }
  return d;
}

function formatCompactVal(v) {
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  const sign = v > 0 ? '+' : v < 0 ? '-' : '';
  if (abs >= 10000) return `${sign}${(abs / 1000).toFixed(1)}k`;
  return `${sign}${Math.round(abs)}`;
}

function renderSingleLiveSparkChart(container, rows, {
  kind = 'value',
  getValue,
  formatAxis,
  formatHoverVal,
  emptyText,
  ariaLabel,
  fixedMinZero = false,
  isPercent = false,
} = {}) {
  if (!container) return;
  if (!Array.isArray(rows) || !rows.length) {
    container.innerHTML = `<div class="live-chart-empty"><span>${emptyText}</span></div>`;
    return;
  }

  const rawVals = rows.map(getValue);
  const finite = rawVals.filter(v => typeof v === 'number' && Number.isFinite(v));
  if (!finite.length) {
    container.innerHTML = `<div class="live-chart-empty"><span>${emptyText}</span></div>`;
    return;
  }

  // Match real container pixel aspect ratio (1:1 CSS px) so fonts & stroke widths stay crisp and never distort!
  const rectW = Math.round(container.clientWidth || 0);
  const rectH = Math.round(container.clientHeight || 0);
  const width = rectW >= 180 ? rectW : 310;
  const height = rectH >= 90 ? rectH : 128;
  const pad = {top: 12, right: 12, bottom: 20, left: 38};
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(36, height - pad.top - pad.bottom);

  const xOf = i => (rows.length === 1 ? pad.left + plotW * 0.5 : pad.left + (i / (rows.length - 1)) * plotW);

  let minY, maxY, ticks;
  if (isPercent) {
    minY = 0;
    const peak = Math.max(...finite);
    maxY = peak <= 25 ? 30 : peak <= 45 ? 50 : peak <= 75 ? 80 : 100;
    ticks = [0, Math.round(maxY / 2), maxY];
  } else {
    const lo = fixedMinZero ? 0 : Math.min(0, ...finite);
    const hi = Math.max(0, ...finite);
    const span = Math.max(100, hi - lo);
    const paddedLo = lo < 0 ? lo - span * 0.06 : 0;
    const paddedHi = hi > 0 ? hi + span * 0.06 : 0;
    const nice = computeNiceTicks(paddedLo, paddedHi, 4);
    minY = nice.minY;
    maxY = nice.maxY;
    // Keep at most 3 clean ticks (min, 0 or mid, max) so labels never crowd
    const midTick = (minY < 0 && maxY > 0) ? 0 : Math.round((minY + maxY) / 2);
    ticks = [...new Set([minY, midTick, maxY])].sort((a, b) => a - b);
  }

  const yOf = v => pad.top + ((maxY - v) / Math.max(1, maxY - minY)) * plotH;
  const baseLineY = isPercent ? (pad.top + plotH) : Math.max(pad.top, Math.min(pad.top + plotH, yOf(0)));

  const pts = [];
  rows.forEach((d, i) => {
    const v = rawVals[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return;
    pts.push({x: xOf(i), y: yOf(v), v, d});
  });

  const lastPt = pts.at(-1);
  const strokeColor = kind === 'win'
    ? '#d97706'
    : (lastPt && lastPt.v < 0 ? '#e11d48' : '#0f766e');
  const gradId = nextUid(`live-sp-${kind}`);
  const linePath = buildSmoothPath(pts);
  const areaPath = pts.length > 1
    ? `${linePath} L${pts.at(-1).x.toFixed(1)},${baseLineY.toFixed(1)} L${pts[0].x.toFixed(1)},${baseLineY.toFixed(1)} Z`
    : '';

  const firstStep = rows[0]?.step ?? 1;
  const lastStep = rows.at(-1)?.step ?? rows.length;
  const escapeTxt = s => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const formatShanten = sh => (sh === 0 ? '听牌' : Number.isInteger(sh) && sh > 0 ? `${sh}向听` : null);

  container.innerHTML = `
    <div class="chart-wrap live-chart-wrap">
      <svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" class="live-spark-svg" role="img" aria-label="${ariaLabel}">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${strokeColor}" stop-opacity="0.18" />
            <stop offset="100%" stop-color="${strokeColor}" stop-opacity="0.01" />
          </linearGradient>
        </defs>

        ${ticks.map(val => {
          const y = yOf(val);
          const isZero = !isPercent && val === 0;
          return `
            <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" class="${isZero ? 'spark-zero-line' : 'spark-grid-line'}" />
            <text x="${pad.left - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" class="spark-axis-label">${formatAxis(val)}</text>
          `;
        }).join('')}

        ${areaPath ? `<path d="${areaPath}" fill="url(#${gradId})" />` : ''}
        ${pts.length > 1 ? `<path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" />` : ''}

        ${lastPt ? `
          <circle cx="${lastPt.x.toFixed(1)}" cy="${lastPt.y.toFixed(1)}" r="7" fill="${strokeColor}" opacity="0.14" />
          <circle cx="${lastPt.x.toFixed(1)}" cy="${lastPt.y.toFixed(1)}" r="3.4" fill="${strokeColor}" stroke="#ffffff" stroke-width="1.6" />
        ` : ''}

        <line class="chart-crosshair" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}" hidden />
        <circle class="chart-hover-ring" cx="0" cy="0" r="4.2" fill="#ffffff" stroke="${strokeColor}" stroke-width="2.1" hidden />
        <rect class="chart-overlay" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" />

        ${rows.length === 1
          ? `<text x="${xOf(0).toFixed(1)}" y="${height - 4}" text-anchor="middle" class="spark-axis-label">第${firstStep}手</text>`
          : `<text x="${pad.left}" y="${height - 4}" class="spark-axis-label">#${firstStep}</text>
             <text x="${width - pad.right}" y="${height - 4}" text-anchor="end" class="spark-axis-label">#${lastStep}</text>`}
      </svg>
      <div class="chart-tooltip" hidden></div>
    </div>
  `;

  attachInteractiveTooltip(container, {
    svgSel: '.live-spark-svg',
    width,
    height,
    pad,
    plotW,
    points: pts,
    formatHtml: d => {
      const sh = formatShanten(d.shanten);
      return `
        <div class="tt-head">第 ${d.step} 手 · ${escapeTxt(d.actionText)}</div>
        <div class="tt-meta">${escapeTxt(d.time || '')}${sh ? ` · ${sh}` : ''}</div>
        <div class="tt-vals">${formatHoverVal(d)}</div>
      `;
    },
  });
}

export function renderLiveValueChart(container, history = [], {mode = 'value'} = {}) {
  if (mode === 'win' || mode === 'prob') {
    return renderLiveWinChart(container, history);
  }
  return renderSingleLiveSparkChart(container, history, {
    kind: 'value',
    getValue: r => (typeof r?.value === 'number' ? r.value : (typeof r?.off === 'number' ? r.off : null)),
    formatAxis: v => formatCompactVal(v),
    formatHoverVal: d => {
      const val = typeof d.value === 'number' ? d.value : d.off;
      const valStr = typeof val === 'number' ? (val >= 0 ? `+${val.toFixed(1)}` : val.toFixed(1)) : '—';
      const deltaStr = typeof d.offDelta === 'number' ? ` (${d.offDelta >= 0 ? '+' : ''}${d.offDelta.toFixed(1)})` : '';
      return `局面价值 <strong>${valStr}</strong>${deltaStr}`;
    },
    emptyText: '等待首手价值评估…',
    ariaLabel: '本局局面价值折线图',
    isPercent: false,
  });
}

export function renderLiveWinChart(container, history = []) {
  return renderSingleLiveSparkChart(container, history, {
    kind: 'win',
    getValue: r => (typeof r?.pWin === 'number' ? Math.max(0, Math.min(100, r.pWin)) : null),
    formatAxis: v => `${v}%`,
    formatHoverVal: d => `和牌率 <strong>${typeof d.pWin === 'number' ? d.pWin.toFixed(1) + '%' : '—'}</strong>${d.pRon != null ? ` · 铳险 ${d.pRon.toFixed(2)}%` : ''}`,
    emptyText: '等待和牌率估计…',
    ariaLabel: '本局和牌率折线图',
    fixedMinZero: true,
    isPercent: true,
  });
}
