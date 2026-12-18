/**
 * Interactive SVG Diagram Engine for CMOS Sigma-Delta ADC Studio
 *   1. Dynamic Full System Signal Flow Graph (SFG) adapting to L, CT/DT/Hybrid, CIFF/CIFB, LP/BP, ELD
 *   2. Interactive CMOS Circuit Schematics (CT/DT Integrators, CT/DT Adders, Bandpass Resonator, Quantizer+DWA)
 *      with Fully-Differential / Single-Ended switching & live phi1/phi2 charge-flow highlighting!
 */
const Diagrams = (() => {
  const C = {
    maroon: '#6c1135', maroonSoft: '#f7eef2',
    gold: '#b88a2e', goldSoft: '#fdf7e9',
    blue: '#0e5a8a', blueSoft: '#ebf5fb',
    green: '#1d6f42', greenSoft: '#eafaf1',
    dark: '#1c202a', muted: '#5b6375',
    red: '#c0392b',
  };

  function arrowDef() {
    return `<defs>
      <marker id="arrDark" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="${C.dark}"/>
      </marker>
      <marker id="arrMaroon" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="${C.maroon}"/>
      </marker>
      <marker id="arrGreen" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="${C.green}"/>
      </marker>
      <marker id="arrBlue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="${C.blue}"/>
      </marker>
    </defs>`;
  }

  // ==================== 1. DYNAMIC FULL SIGNAL FLOW GRAPH ====================
  function renderFullSFG(cfg, ntf) {
    const L = ntf.effOrder;
    const isBP = cfg.bandType === 'bp';
    const isCIFF = cfg.topoType === 'ciff';
    const stageCount = isBP ? Math.max(1, L / 2) : L;
    const stageGap = stageCount <= 2 ? 235 : stageCount === 3 ? 215 : stageCount === 4 ? 198 : 182;
    const startX = 145;
    const quantX = startX + stageCount * stageGap + 105;
    const W = quantX + 168;
    const H = 378;
    const Y = 178;

    let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${arrowDef()}`;

    // Determine CT/DT per stage from custom builder array `cfg.stages`
    const stageTypes = [];
    for (let i = 0; i < stageCount; i++) {
      if (cfg.stages && cfg.stages[i]) stageTypes.push(cfg.stages[i].type);
      else stageTypes.push(cfg.domain === 'ct' || (cfg.domain === 'hybrid' && i === 0) ? 'ct' : 'dt');
    }
    const hasCT = stageTypes.includes('ct');
    const hasDT = stageTypes.includes('dt');

    // Clean subtle technical blueprint grid background
    svg += `<rect x="4" y="4" width="${W - 8}" height="${H - 8}" rx="10" fill="#f8fbff" stroke="#cbd5e1" stroke-width="1"/>`;
    if (hasCT && hasDT) {
      const firstDT = stageTypes.indexOf('dt');
      const splitX = startX + firstDT * stageGap - 40;
      svg += `<rect x="75" y="18" width="${Math.max(90, splitX - 80)}" height="340" rx="10" fill="#fffbeb" stroke="#d97706" stroke-dasharray="5,4" stroke-width="1.3"/>`;
      svg += `<text x="${75 + Math.max(90, splitX - 80) / 2}" y="37" text-anchor="middle" font-size="11.5" font-weight="700" fill="#b45309">CT Continuous-Time</text>`;
      svg += `<rect x="${splitX + 8}" y="18" width="${W - splitX - 24}" height="340" rx="10" fill="#eff6ff" stroke="#1d4ed8" stroke-dasharray="5,4" stroke-width="1.3"/>`;
      svg += `<text x="${splitX + 8 + (W - splitX - 24) / 2}" y="37" text-anchor="middle" font-size="11.5" font-weight="700" fill="#1d4ed8">DT Switched-Cap (${cfg.polarity === 'diff' ? 'Diff' : 'SE'})</text>`;
    } else if (hasCT) {
      svg += `<rect x="75" y="18" width="${W - 95}" height="340" rx="10" fill="#fffbeb" stroke="#d97706" stroke-dasharray="5,4" stroke-width="1.3"/>`;
      svg += `<text x="${W / 2 + 25}" y="37" text-anchor="middle" font-size="11.5" font-weight="700" fill="#b45309">Full Continuous-Time (CT) — ${cfg.polarity === 'diff' ? 'Fully-Differential' : 'Single-Ended'}</text>`;
    } else {
      svg += `<rect x="75" y="18" width="${W - 95}" height="340" rx="10" fill="#eff6ff" stroke="#1d4ed8" stroke-dasharray="5,4" stroke-width="1.3"/>`;
      svg += `<text x="${W / 2 + 25}" y="37" text-anchor="middle" font-size="11.5" font-weight="700" fill="#1d4ed8">Full Discrete-Time (DT SC) — ${cfg.polarity === 'diff' ? 'Fully-Differential' : 'Single-Ended'}</text>`;
    }

    // Input arrow & U(s)/U(z)
    const inLabel = stageTypes[0] === 'dt' ? 'U(z)' : 'U(s)';
    svg += `<text x="30" y="${Y + 5}" text-anchor="middle" font-size="15" font-weight="800" fill="${C.dark}">${inLabel}</text>`;
    svg += `<line x1="54" y1="${Y}" x2="96" y2="${Y}" stroke="${C.dark}" stroke-width="2" marker-end="url(#arrDark)"/>`;

    // First input summer
    svg += `<g class="svg-clickable" data-block="adder_in">
      <circle cx="114" cy="${Y}" r="16" fill="#fff" stroke="#1d4ed8" stroke-width="2"/>
      <text x="114" y="${Y + 5}" text-anchor="middle" font-size="18" font-weight="700" fill="#1d4ed8">+</text>
      <text x="128" y="${Y + 26}" font-size="13" font-weight="800" fill="#dc2626">−</text>
    </g>`;

    const nodeX = [];
    for (let i = 0; i < stageCount; i++) {
      const bx = startX + i * stageGap;
      const isCT = stageTypes[i] === 'ct';
      const stObj = (cfg.stages && cfg.stages[i]) || { k: 1.0, c: 1.0 };
      const kVal = (+stObj.k).toFixed(2);
      const cVal = (+stObj.c).toFixed(2);
      const fill = isCT ? '#ffffff' : '#ecfdf5';
      const stroke = isCT ? '#d97706' : '#059669';
      const blockId = isBP ? 'bp_res' : (isCT ? 'ct_int' : 'dt_int');
      const bwBox = stageCount >= 4 ? 102 : 110;
      const title = isBP ? `BP Res ${i + 1}` : `${isCT ? 'CT' : 'DT'} Int ${i + 1}`;
      const tfTxt = isBP
        ? (isCT ? `k${i + 1}=${kVal} BP` : `−${kVal}z⁻²/(1+z⁻²)`)
        : (isCT ? `${kVal} / (s·Ts)` : (i % 2 === 0 ? `${kVal}·z⁻¹/(1−z⁻¹)` : `${kVal}/(1−z⁻¹)`));

      // ONLY Stage 0 draws the incoming line from the first input summer (130 -> bx).
      // Stages i > 0 already receive their arrow cleanly from the previous inter-stage '+' circle!
      if (i === 0) {
        svg += `<line x1="130" y1="${Y}" x2="${bx - 1}" y2="${Y}" stroke="${C.dark}" stroke-width="2" marker-end="url(#arrDark)"/>`;
      }

      svg += `<g class="svg-clickable" data-block="${blockId}">
        <rect x="${bx}" y="${Y - 30}" width="${bwBox}" height="60" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="2"/>
        <text x="${bx + bwBox / 2}" y="${Y - 6}" text-anchor="middle" font-size="11.5" font-weight="800" fill="${C.dark}">${title}</text>
        <text x="${bx + bwBox / 2}" y="${Y + 15}" text-anchor="middle" font-size="10.5" font-weight="700" fill="${stroke}">${tfTxt}</text>
      </g>`;

      const outX = bx + bwBox;
      const hasSampler = i < stageCount - 1 && isCT && stageTypes[i + 1] === 'dt';
      const tapX = hasSampler ? outX + 42 : outX + 16;
      nodeX.push(tapX);

      // Inter-stage '+' circle center (cleanly spaced right before next stage)
      const nextBx = bx + stageGap;
      const sx = nextBx - 26;

      if (hasSampler) {
        svg += `<line x1="${outX}" y1="${Y}" x2="${outX + 10}" y2="${Y}" stroke="${C.dark}" stroke-width="2"/>`;
        svg += `<g class="svg-clickable" data-block="sampler">
          <circle cx="${outX + 10}" cy="${Y}" r="3.2" fill="#dc2626"/>
          <line x1="${outX + 10}" y1="${Y}" x2="${outX + 26}" y2="${Y - 13}" stroke="#dc2626" stroke-width="2.4"/>
          <circle cx="${outX + 30}" cy="${Y}" r="3.2" fill="#dc2626"/>
          <text x="${outX + 20}" y="${Y + 21}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#dc2626">Ts</text>
        </g>`;
        svg += `<line x1="${outX + 30}" y1="${Y}" x2="${sx - 14}" y2="${Y}" stroke="${C.dark}" stroke-width="2" marker-end="url(#arrDark)"/>`;
      } else if (i < stageCount - 1) {
        svg += `<line x1="${outX}" y1="${Y}" x2="${sx - 14}" y2="${Y}" stroke="${C.dark}" stroke-width="2" marker-end="url(#arrDark)"/>`;
      } else {
        svg += `<line x1="${outX}" y1="${Y}" x2="${quantX - 55}" y2="${Y}" stroke="${C.dark}" stroke-width="2" marker-end="url(#arrDark)"/>`;
      }

      if (i < stageCount - 1) {
        svg += `<g class="svg-clickable" data-block="adder_mid">
          <circle cx="${sx}" cy="${Y}" r="13" fill="#fff" stroke="#1d4ed8" stroke-width="2"/>
          <text x="${sx}" y="${Y + 5}" text-anchor="middle" font-size="15" font-weight="700" fill="#1d4ed8">+</text>
        </g>`;
        svg += `<line x1="${sx + 13}" y1="${Y}" x2="${nextBx - 1}" y2="${Y}" stroke="${C.dark}" stroke-width="2" marker-end="url(#arrDark)"/>`;
      }

      if (isCIFF && i < stageCount - 1) {
        const fy = 56 + i * 24;
        svg += `<circle cx="${tapX}" cy="${Y}" r="3.2" fill="#1d4ed8"/>`;
        svg += `<polyline points="${tapX},${Y} ${tapX},${fy} ${quantX - 38},${fy} ${quantX - 38},${Y - 18}" fill="none" stroke="#1d4ed8" stroke-width="1.5" marker-end="url(#arrBlue)"/>`;
        const mx = (tapX + quantX - 38) / 2;
        svg += `<rect x="${mx - 26}" y="${fy - 10}" width="52" height="19" rx="4" fill="#eff6ff" stroke="#1d4ed8" stroke-width="1.2"/>`;
        svg += `<text x="${mx}" y="${fy + 3}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#1d4ed8">c${i + 1}=${cVal}</text>`;
      }
    }

    // Local Resonator feedback (-g1)
    if (cfg.optZero && !isBP && stageCount >= 2) {
      const fromX = nodeX[stageCount - 1] - 6;
      const toSx = startX + (stageCount - 1) * stageGap - 28;
      const gy = Y + 64;
      const g1Txt = cfg.manualMode && cfg.customG1 !== undefined ? (+cfg.customG1).toFixed(4) : ntf.g1.toFixed(4);
      svg += `<circle cx="${fromX}" cy="${Y}" r="3.5" fill="${C.green}"/>`;
      svg += `<polyline points="${fromX},${Y} ${fromX},${gy} ${toSx},${gy} ${toSx},${Y + 14}" fill="none" stroke="${C.green}" stroke-width="1.8" marker-end="url(#arrGreen)"/>`;
      svg += `<g class="svg-clickable" data-block="resonator">
        <rect x="${(fromX + toSx) / 2 - 44}" y="${gy - 12}" width="88" height="24" rx="5" fill="#fff" stroke="${C.green}" stroke-width="1.6"/>
        <text x="${(fromX + toSx) / 2}" y="${gy + 4}" text-anchor="middle" font-size="10" font-weight="800" fill="${C.green}">−g1=${g1Txt}</text>
      </g>`;
    }

    // Quantizer Input Summer
    svg += `<g class="svg-clickable" data-block="adder_q">
      <circle cx="${quantX - 38}" cy="${Y}" r="16" fill="#eff6ff" stroke="#1d4ed8" stroke-width="2"/>
      <text x="${quantX - 38}" y="${Y + 5}" text-anchor="middle" font-size="17" font-weight="700" fill="#1d4ed8">+</text>
    </g>`;
    svg += `<line x1="${quantX - 22}" y1="${Y}" x2="${quantX}" y2="${Y}" stroke="${C.dark}" stroke-width="2" marker-end="url(#arrDark)"/>`;

    // Quantizer block
    svg += `<g class="svg-clickable" data-block="quantizer">
      <rect x="${quantX}" y="${Y - 28}" width="96" height="56" rx="8" fill="#1d4ed8" stroke="#1e40af" stroke-width="2"/>
      <text x="${quantX + 48}" y="${Y - 4}" text-anchor="middle" font-size="12" font-weight="800" fill="#fff">${cfg.bits}-bit Quant</text>
      <text x="${quantX + 48}" y="${Y + 14}" text-anchor="middle" font-size="10.5" fill="#dbeafe">${Math.pow(2, cfg.bits)} levels (+E)</text>
    </g>`;

    const outEnd = quantX + 150;
    svg += `<line x1="${quantX + 96}" y1="${Y}" x2="${outEnd}" y2="${Y}" stroke="${C.dark}" stroke-width="2" marker-end="url(#arrDark)"/>`;
    svg += `<text x="${outEnd - 10}" y="${Y - 12}" text-anchor="middle" font-size="14" font-weight="800" fill="${C.dark}">Y(z)</text>`;

    // ELD Direct Compensation Path (-k0 z^-1)
    const fbTapX = quantX + 118;
    if (cfg.eld > 0) {
      const eldY = Y + 66;
      const k0Txt = cfg.manualMode && cfg.customK0 !== undefined ? (+cfg.customK0).toFixed(2) : ntf.k0.toFixed(2);
      svg += `<circle cx="${fbTapX}" cy="${Y}" r="3.5" fill="#dc2626"/>`;
      svg += `<polyline points="${fbTapX},${Y} ${fbTapX},${eldY} ${quantX - 38},${eldY} ${quantX - 38},${Y + 18}" fill="none" stroke="#dc2626" stroke-width="1.6" stroke-dasharray="5,3" marker-end="url(#arrMaroon)"/>`;
      svg += `<g class="svg-clickable" data-block="eld">
        <rect x="${quantX - 4}" y="${eldY - 12}" width="88" height="24" rx="5" fill="#fef2f2" stroke="#dc2626" stroke-width="1.4"/>
        <text x="${quantX + 40}" y="${eldY + 4}" text-anchor="middle" font-size="10" font-weight="800" fill="#dc2626">−k0=${k0Txt}·z⁻¹</text>
      </g>`;
    }

    // Main Feedback DAC Rail
    const fbY = 324;
    svg += `<circle cx="${fbTapX}" cy="${Y}" r="3.5" fill="#dc2626"/>`;
    svg += `<polyline points="${fbTapX},${Y} ${fbTapX},${fbY} 114,${fbY} 114,${Y + 18}" fill="none" stroke="#dc2626" stroke-width="2" marker-end="url(#arrMaroon)"/>`;

    if (!isCIFF && stageCount > 1) {
      for (let i = 1; i < stageCount; i++) {
        const sx = startX + i * stageGap - 28;
        const cVal = cfg.stages && cfg.stages[i] ? (+cfg.stages[i].c).toFixed(2) : '1.0';
        svg += `<circle cx="${sx}" cy="${fbY}" r="3.5" fill="#dc2626"/>`;
        svg += `<line x1="${sx}" y1="${fbY}" x2="${sx}" y2="${Y + 15}" stroke="#dc2626" stroke-width="1.6" marker-end="url(#arrMaroon)"/>`;
        svg += `<rect x="${sx - 22}" y="${fbY - 36}" width="44" height="18" rx="4" fill="#fef2f2" stroke="#dc2626"/>`;
        svg += `<text x="${sx}" y="${fbY - 23}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#dc2626">a${i + 1}=${cVal}</text>`;
      }
    }

    const dacLabel = cfg.bits > 1 && cfg.dwa
      ? `${cfg.bits}-bit DWA DAC (ELD=${cfg.eld}Ts)`
      : `${cfg.bits}-bit Feedback DAC (ELD=${cfg.eld}Ts)`;
    svg += `<g class="svg-clickable" data-block="dac">
      <rect x="210" y="${fbY - 16}" width="220" height="32" rx="7" fill="#fef2f2" stroke="#dc2626" stroke-width="1.8"/>
      <text x="320" y="${fbY + 4}" text-anchor="middle" font-size="11.5" font-weight="800" fill="#b91c1c">${dacLabel}</text>
    </g>`;

    svg += `</svg>`;
    return svg;
  }

  // ==================== 2. IEEE-GRADE INTERACTIVE CMOS BUILDING BLOCK SCHEMATICS ====================
  function drawOpAmp(cx, cy, isDiff) {
    // Clean IEEE triangle: left edge at cx-38, apex at cx+44, height +/-44
    // At y = cy +/- 16, hypotenuse x = cx + 44 - (16/44)*82 = cx + 14.2
    let s = `<g>
      <polygon points="${cx - 38},${cy - 44} ${cx - 38},${cy + 44} ${cx + 46},${cy}" fill="#eff6ff" stroke="#1d4ed8" stroke-width="2.2" stroke-linejoin="round"/>
      <text x="${cx - 26}" y="${cy - 14}" font-size="14" font-weight="800" fill="#1d4ed8">−</text>
      <text x="${cx - 26}" y="${cy + 24}" font-size="14" font-weight="800" fill="#1d4ed8">+</text>`;
    if (isDiff) {
      // Clean differential output stubs right from hypotenuse!
      s += `<line x1="${cx + 16}" y1="${cy - 16}" x2="${cx + 52}" y2="${cy - 16}" stroke="#0f172a" stroke-width="2"/>`;
      s += `<line x1="${cx + 16}" y1="${cy + 16}" x2="${cx + 52}" y2="${cy + 16}" stroke="#0f172a" stroke-width="2"/>`;
      s += `<text x="${cx - 2}" y="${cy - 9}" font-size="11" font-weight="800" fill="#1d4ed8">+</text>`;
      s += `<text x="${cx - 2}" y="${cy + 16}" font-size="11" font-weight="800" fill="#1d4ed8">−</text>`;
      s += `<text x="${cx}" y="${cy + 62}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#475569">Fully-Diff OTA + CMFB</text>`;
    } else {
      s += `<line x1="${cx + 46}" y1="${cy}" x2="${cx + 52}" y2="${cy}" stroke="#0f172a" stroke-width="2"/>`;
      s += `<text x="${cx}" y="${cy + 62}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#475569">Single-Ended OTA</text>`;
    }
    s += `</g>`;
    return s;
  }

  function drawResistorH(x, y, label) {
    // True IEEE Zigzag Resistor (width = 52)
    return `<g>
      <polyline points="${x},${y} ${x+6},${y} ${x+10},${y-8} ${x+17},${y+8} ${x+24},${y-8} ${x+31},${y+8} ${x+38},${y-8} ${x+43},${y} ${x+50},${y}"
        fill="none" stroke="#b45309" stroke-width="2" stroke-linejoin="round"/>
      <text x="${x + 25}" y="${y - 13}" text-anchor="middle" font-size="11" font-weight="700" fill="#0f172a">${label}</text>
    </g>`;
  }

  function drawCapH(x, y, label, col = '#1d4ed8', labelBelow = false) {
    const ty = labelBelow ? y + 25 : y - 16;
    return `<g>
      <line x1="${x}" y1="${y}" x2="${x + 16}" y2="${y}" stroke="${col}" stroke-width="2"/>
      <line x1="${x + 16}" y1="${y - 13}" x2="${x + 16}" y2="${y + 13}" stroke="${col}" stroke-width="2.8"/>
      <line x1="${x + 24}" y1="${y - 13}" x2="${x + 24}" y2="${y + 13}" stroke="${col}" stroke-width="2.8"/>
      <line x1="${x + 24}" y1="${y}" x2="${x + 40}" y2="${y}" stroke="${col}" stroke-width="2"/>
      <text x="${x + 20}" y="${ty}" text-anchor="middle" font-size="11" font-weight="700" fill="${col}">${label}</text>
    </g>`;
  }

  function drawSwitch(x, y, clkLabel, isClosed) {
    const col = isClosed ? '#059669' : '#94a3b8';
    const blade = isClosed
      ? `<line x1="${x}" y1="${y}" x2="${x + 28}" y2="${y}" stroke="${col}" stroke-width="2.8"/>`
      : `<line x1="${x}" y1="${y}" x2="${x + 24}" y2="${y - 12}" stroke="${col}" stroke-width="2.2"/>`;
    return `<g>
      <circle cx="${x}" cy="${y}" r="3.2" fill="${col}"/>
      ${blade}
      <circle cx="${x + 28}" cy="${y}" r="3.2" fill="${col}"/>
      <text x="${x + 14}" y="${y - 15}" text-anchor="middle" font-size="10.5" font-weight="800" fill="${col}">${clkLabel}</text>
    </g>`;
  }

  function drawSwitchV(x, yTop, clkLabel, isClosed, goUp) {
    const col = isClosed ? '#059669' : '#94a3b8';
    const dir = goUp ? -1 : 1;
    const y1 = yTop + dir * 8;
    const y2 = yTop + dir * 32;
    const yRef = yTop + dir * 44;
    const blade = isClosed
      ? `<line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="${col}" stroke-width="2.6"/>`
      : `<line x1="${x}" y1="${y1}" x2="${x + 11}" y2="${y1 + dir * 20}" stroke="${col}" stroke-width="2"/>`;
    return `<g>
      <line x1="${x}" y1="${yTop}" x2="${x}" y2="${y1}" stroke="${col}" stroke-width="1.8"/>
      <circle cx="${x}" cy="${y1}" r="2.8" fill="${col}"/>
      ${blade}
      <circle cx="${x}" cy="${y2}" r="2.8" fill="${col}"/>
      <line x1="${x}" y1="${y2}" x2="${x}" y2="${yRef}" stroke="${col}" stroke-width="1.8"/>
      <line x1="${x - 8}" y1="${yRef}" x2="${x + 8}" y2="${yRef}" stroke="${col}" stroke-width="2.2"/>
      <text x="${x + 14}" y="${(y1 + y2) / 2 + 3}" font-size="9.5" font-weight="800" fill="${col}">${clkLabel}</text>
      <text x="${x}" y="${yRef + dir * 11}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#64748b">Vcm</text>
    </g>`;
  }

  function renderBuildingBlock(blockKey, polarity, phase) {
    const isDiff = polarity === 'diff';
    const isPhi1 = phase === 'phi1';
    const W = 780, H = 350;
    let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${arrowDef()}`;
    svg += `<rect x="4" y="4" width="${W - 8}" height="${H - 8}" rx="10" fill="#f8fbff" stroke="#cbd5e1" stroke-width="1"/>`;
    let title = '', info = '';

    if (blockKey === 'ct_int') {
      title = `CT Active-RC Integrator (${isDiff ? 'Fully-Differential' : 'Single-Ended'})`;
      const cx = 445, cy = 175;
      svg += drawOpAmp(cx, cy, isDiff);
      if (isDiff) {
        // Top P-branch (y = 155)
        svg += `<text x="58" y="159" font-size="12.5" font-weight="800" fill="#0f172a">Vin+</text>`;
        svg += `<line x1="94" y1="155" x2="152" y2="155" stroke="#0f172a" stroke-width="2"/>`;
        svg += drawResistorH(152, 155, 'Rin');
        svg += `<line x1="202" y1="155" x2="407" y2="155" stroke="#0f172a" stroke-width="2"/>`;
        // DAC feedback top
        svg += `<text x="58" y="102" font-size="12" font-weight="700" fill="#dc2626">Vdac−</text>`;
        svg += `<line x1="104" y1="98" x2="152" y2="98" stroke="#dc2626" stroke-width="1.8"/>`;
        svg += drawResistorH(152, 98, 'Rdac');
        svg += `<polyline points="202,98 275,98 275,155" fill="none" stroke="#dc2626" stroke-width="1.8"/>`;
        svg += `<circle cx="275" cy="155" r="3.5" fill="#dc2626"/>`;
        // Top Cint
        svg += `<circle cx="335" cy="155" r="3.5" fill="#1d4ed8"/>`;
        svg += `<polyline points="335,155 335,72 425,72" fill="none" stroke="#1d4ed8" stroke-width="2"/>`;
        svg += drawCapH(425, 72, 'Cint', '#1d4ed8');
        svg += `<polyline points="465,72 555,72 555,159 497,159" fill="none" stroke="#1d4ed8" stroke-width="2"/>`;
        svg += `<circle cx="555" cy="159" r="3.5" fill="#1d4ed8"/>`;
        svg += `<line x1="555" y1="159" x2="640" y2="159" stroke="#0f172a" stroke-width="2" marker-end="url(#arrDark)"/>`;
        svg += `<text x="652" y="163" font-size="13" font-weight="800" fill="#0f172a">Vo−</text>`;
        // Bottom N-branch (y = 195)
        svg += `<text x="58" y="199" font-size="12.5" font-weight="800" fill="#0f172a">Vin−</text>`;
        svg += `<line x1="94" y1="195" x2="152" y2="195" stroke="#0f172a" stroke-width="2"/>`;
        svg += drawResistorH(152, 195, 'Rin');
        svg += `<line x1="202" y1="195" x2="407" y2="195" stroke="#0f172a" stroke-width="2"/>`;
        svg += `<text x="58" y="254" font-size="12" font-weight="700" fill="#dc2626">Vdac+</text>`;
        svg += `<line x1="104" y1="250" x2="152" y2="250" stroke="#dc2626" stroke-width="1.8"/>`;
        svg += drawResistorH(152, 250, 'Rdac');
        svg += `<polyline points="202,250 275,250 275,195" fill="none" stroke="#dc2626" stroke-width="1.8"/>`;
        svg += `<circle cx="275" cy="195" r="3.5" fill="#dc2626"/>`;
        svg += `<circle cx="335" cy="195" r="3.5" fill="#1d4ed8"/>`;
        svg += `<polyline points="335,195 335,280 425,280" fill="none" stroke="#1d4ed8" stroke-width="2"/>`;
        svg += drawCapH(425, 280, 'Cint', '#1d4ed8', true);
        svg += `<polyline points="465,280 555,280 555,191 497,191" fill="none" stroke="#1d4ed8" stroke-width="2"/>`;
        svg += `<circle cx="555" cy="191" r="3.5" fill="#1d4ed8"/>`;
        svg += `<line x1="555" y1="191" x2="640" y2="191" stroke="#0f172a" stroke-width="2" marker-end="url(#arrDark)"/>`;
        svg += `<text x="652" y="195" font-size="13" font-weight="800" fill="#0f172a">Vo+</text>`;
      } else {
        svg += `<text x="65" y="159" font-size="13" font-weight="800" fill="#0f172a">Vin</text>`;
        svg += `<line x1="98" y1="155" x2="175" y2="155" stroke="#0f172a" stroke-width="2"/>`;
        svg += drawResistorH(175, 155, 'Rin');
        svg += `<line x1="225" y1="155" x2="407" y2="155" stroke="#0f172a" stroke-width="2"/>`;
        svg += `<circle cx="335" cy="155" r="3.5" fill="#1d4ed8"/>`;
        svg += `<polyline points="335,155 335,72 425,72" fill="none" stroke="#1d4ed8" stroke-width="2"/>`;
        svg += drawCapH(425, 72, 'Cint', '#1d4ed8');
        svg += `<polyline points="465,72 555,72 555,175 497,175" fill="none" stroke="#1d4ed8" stroke-width="2"/>`;
        svg += `<circle cx="555" cy="175" r="3.5" fill="#1d4ed8"/>`;
        svg += `<line x1="555" y1="175" x2="645" y2="175" stroke="#0f172a" stroke-width="2" marker-end="url(#arrDark)"/>`;
        svg += `<text x="658" y="179" font-size="13" font-weight="800" fill="#0f172a">Vout</text>`;
        svg += `<polyline points="407,195 360,195 360,242" fill="none" stroke="#64748b" stroke-width="2"/>`;
        svg += `<line x1="348" y1="242" x2="372" y2="242" stroke="#64748b" stroke-width="2.5"/>`;
        svg += `<text x="360" y="260" text-anchor="middle" font-size="11.5" font-weight="700" fill="#64748b">Vcm</text>`;
      }
      info = `<strong>Transfer Function:</strong> $$H_{\\text{CT}}(s) = -\\frac{1}{s\\,R_{\\text{in}} C_{\\text{int}}} = -\\frac{k_1}{s\\,T_s}, \\quad k_1 = \\frac{T_s}{R_{\\text{in}} C_{\\text{int}}}$$`;
    } else if (blockKey === 'ct_sum') {
      title = `CT Active-RC Weighted Summer (${isDiff ? 'Fully-Differential' : 'Single-Ended'})`;
      const cx = 460, cy = 175;
      svg += drawOpAmp(cx, cy, isDiff);
      const yList = isDiff ? [86, 134, 216, 264] : [100, 155, 210];
      const lbls = isDiff ? ['V1+', 'V2+', 'V1−', 'V2−'] : ['V1', 'V2', 'V3'];
      const rLbls = isDiff ? ['R1', 'R2', 'R1', 'R2'] : ['R1', 'R2', 'R3'];
      yList.forEach((yy, idx) => {
        const targetY = isDiff ? (idx < 2 ? 155 : 195) : 155;
        svg += `<text x="68" y="${yy + 4}" font-size="12.5" font-weight="800" fill="#0f172a">${lbls[idx]}</text>`;
        svg += `<line x1="102" y1="${yy}" x2="165" y2="${yy}" stroke="#0f172a" stroke-width="2"/>`;
        svg += drawResistorH(165, yy, rLbls[idx]);
        svg += `<polyline points="215,${yy} 305,${yy} 305,${targetY} 422,${targetY}" fill="none" stroke="#0f172a" stroke-width="1.8"/>`;
      });
      svg += `<circle cx="305" cy="155" r="3.5" fill="#0f172a"/>`;
      svg += `<polyline points="360,155 360,64 435,64" fill="none" stroke="#b45309" stroke-width="2"/>`;
      svg += drawResistorH(435, 64, 'Rf');
      svg += `<polyline points="485,64 575,64 575,${isDiff ? 159 : 175} 512,${isDiff ? 159 : 175}" fill="none" stroke="#b45309" stroke-width="2"/>`;
      if (isDiff) {
        svg += `<circle cx="305" cy="195" r="3.5" fill="#0f172a"/>`;
        svg += `<polyline points="360,195 360,286 435,286" fill="none" stroke="#b45309" stroke-width="2"/>`;
        svg += drawResistorH(435, 286, 'Rf');
        svg += `<polyline points="485,286 575,286 575,191 512,191" fill="none" stroke="#b45309" stroke-width="2"/>`;
        svg += `<line x1="575" y1="159" x2="655" y2="159" stroke="#0f172a" stroke-width="2" marker-end="url(#arrDark)"/>`;
        svg += `<line x1="575" y1="191" x2="655" y2="191" stroke="#0f172a" stroke-width="2" marker-end="url(#arrDark)"/>`;
        svg += `<text x="668" y="163" font-size="13" font-weight="800">Vo−</text><text x="668" y="195" font-size="13" font-weight="800">Vo+</text>`;
      } else {
        svg += `<polyline points="422,195 375,195 375,240" fill="none" stroke="#64748b" stroke-width="2"/>`;
        svg += `<line x1="363" y1="240" x2="387" y2="240" stroke="#64748b" stroke-width="2.5"/>`;
        svg += `<text x="375" y="258" text-anchor="middle" font-size="11.5" font-weight="700" fill="#64748b">Vcm</text>`;
        svg += `<line x1="575" y1="175" x2="655" y2="175" stroke="#0f172a" stroke-width="2" marker-end="url(#arrDark)"/>`;
        svg += `<text x="668" y="179" font-size="13" font-weight="800">Vout</text>`;
      }
      info = `<strong>Weighted Summer:</strong> $$V_{\\text{out}} = -R_f \\left(\\frac{V_1}{R_1} + \\frac{V_2}{R_2} + \\cdots \\right)$$`;
    } else if (blockKey === 'dt_int') {
      title = `DT Switched-Capacitor Integrator (${isDiff ? 'Fully-Differential' : 'Single-Ended'} — ${isPhi1 ? 'Φ1 Sample' : 'Φ2 Integrate'})`;
      const cx = 505, cy = 175;
      svg += drawOpAmp(cx, cy, isDiff);
      svg += `<rect x="20" y="16" width="270" height="28" rx="6" fill="${isPhi1 ? '#eff6ff' : '#ecfdf5'}" stroke="${isPhi1 ? '#1d4ed8' : '#059669'}"/>`;
      svg += `<text x="155" y="34" text-anchor="middle" font-size="11.5" font-weight="800" fill="${isPhi1 ? '#1d4ed8' : '#059669'}">${isPhi1 ? '● Φ1 ON: Cs samples Vin (Q = Cs·Vin)' : '● Φ2 ON: Charge transfers from Cs → Ci'}</text>`;

      const drawSCBranch = (y, vinTxt, voutTxt, capY, outY, isTop) => {
        let b = `<text x="38" y="${y + 4}" font-size="12.5" font-weight="800" fill="#0f172a">${vinTxt}</text>`;
        b += `<line x1="76" y1="${y}" x2="108" y2="${y}" stroke="${isPhi1 ? '#1d4ed8' : '#0f172a'}" stroke-width="2"/>`;
        b += drawSwitch(108, y, 'Φ1', isPhi1);
        b += `<line x1="136" y1="${y}" x2="205" y2="${y}" stroke="${isPhi1 ? '#1d4ed8' : '#059669'}" stroke-width="2"/>`;
        // Vertical switch Phi2 -> Vcm
        b += drawSwitchV(172, y, 'Φ2', !isPhi1, isTop);
        b += drawCapH(205, y, 'Cs', isPhi1 ? '#1d4ed8' : '#059669', !isTop);
        b += `<line x1="245" y1="${y}" x2="314" y2="${y}" stroke="${!isPhi1 ? '#059669' : '#1d4ed8'}" stroke-width="2"/>`;
        // Vertical switch Phi1 -> Vcm
        b += drawSwitchV(278, y, 'Φ1', isPhi1, isTop);
        b += drawSwitch(314, y, 'Φ2', !isPhi1);
        b += `<line x1="342" y1="${y}" x2="467" y2="${y}" stroke="${!isPhi1 ? '#059669' : '#0f172a'}" stroke-width="2"/>`;
        // Feedback Ci
        b += `<circle cx="420" cy="${y}" r="3.5" fill="#1d4ed8"/>`;
        b += `<polyline points="420,${y} 420,${capY} 485,${capY}" fill="none" stroke="#1d4ed8" stroke-width="2"/>`;
        b += drawCapH(485, capY, 'Ci', '#1d4ed8', !isTop);
        b += `<polyline points="525,${capY} 615,${capY} 615,${outY} 557,${outY}" fill="none" stroke="#1d4ed8" stroke-width="2"/>`;
        b += `<circle cx="615" cy="${outY}" r="3.5" fill="#1d4ed8"/>`;
        b += `<line x1="615" y1="${outY}" x2="688" y2="${outY}" stroke="#0f172a" stroke-width="2" marker-end="url(#arrDark)"/>`;
        b += `<text x="702" y="${outY + 4}" font-size="12.5" font-weight="800" fill="#0f172a">${voutTxt}</text>`;
        return b;
      };
      if (isDiff) {
        svg += drawSCBranch(150, 'Vin+', 'Vo−', 58, 159, true);
        svg += drawSCBranch(200, 'Vin−', 'Vo+', 292, 191, false);
      } else {
        svg += drawSCBranch(155, 'Vin', 'Vout', 58, 175, true);
        svg += `<polyline points="467,195 430,195 430,242" fill="none" stroke="#64748b" stroke-width="2"/>`;
        svg += `<line x1="418" y1="242" x2="442" y2="242" stroke="#64748b" stroke-width="2.5"/>`;
        svg += `<text x="430" y="260" text-anchor="middle" font-size="11.5" font-weight="700" fill="#64748b">Vcm</text>`;
      }
      info = `<strong>Parasitic-Insensitive SC Integrator:</strong> $$H_{\\text{DT,delay}}(z) = \\frac{C_s}{C_i}\\frac{z^{-1}}{1 - z^{-1}}, \\qquad H_{\\text{DT,nodelay}}(z) = \\frac{C_s}{C_i}\\frac{1}{1 - z^{-1}}$$`;
    } else if (blockKey === 'dt_sum') {
      title = `DT Passive Capacitive Summer (${isDiff ? 'Fully-Differential' : 'Single-Ended'})`;
      const ys = isDiff ? [66, 118, 224, 276] : [80, 140, 200, 260];
      const ins = isDiff ? ['X1+', 'X2+/X3+', 'X1−', 'X2−/X3−'] : ['X1', 'X2', 'X3', '−Y_eld'];
      const caps = isDiff ? ['Cff1', 'Cff2/3', 'Cff1', 'Cff2/3'] : ['Cff1', 'Cff2', 'Cff3', 'Celd'];
      ys.forEach((yy, i) => {
        const busY = isDiff ? (i < 2 ? 140 : 202) : 170;
        svg += `<text x="78" y="${yy + 4}" font-size="12.5" font-weight="800" fill="#0f172a">${ins[i]}</text>`;
        svg += `<line x1="138" y1="${yy}" x2="215" y2="${yy}" stroke="#0f172a" stroke-width="2"/>`;
        svg += drawCapH(215, yy, caps[i], i === 3 && !isDiff ? '#dc2626' : '#1d4ed8');
        svg += `<polyline points="255,${yy} 388,${yy} 388,${busY}" fill="none" stroke="#0f172a" stroke-width="2"/>`;
      });
      if (isDiff) {
        svg += `<circle cx="388" cy="140" r="4" fill="#1d4ed8"/><circle cx="388" cy="202" r="4" fill="#1d4ed8"/>`;
        svg += `<line x1="388" y1="140" x2="510" y2="140" stroke="#1d4ed8" stroke-width="2.2" marker-end="url(#arrBlue)"/>`;
        svg += `<line x1="388" y1="202" x2="510" y2="202" stroke="#1d4ed8" stroke-width="2.2" marker-end="url(#arrBlue)"/>`;
        svg += `<text x="448" y="130" text-anchor="middle" font-size="11.5" font-weight="700" fill="#1d4ed8">Wq+</text>`;
        svg += `<text x="448" y="220" text-anchor="middle" font-size="11.5" font-weight="700" fill="#1d4ed8">Wq−</text>`;
      } else {
        svg += `<circle cx="388" cy="170" r="4.5" fill="#1d4ed8"/>`;
        svg += `<line x1="388" y1="170" x2="510" y2="170" stroke="#1d4ed8" stroke-width="2.2" marker-end="url(#arrBlue)"/>`;
        svg += `<text x="448" y="158" text-anchor="middle" font-size="11.5" font-weight="700" fill="#1d4ed8">Wq (Charge Sharing)</text>`;
      }
      svg += `<rect x="516" y="116" width="175" height="110" rx="10" fill="#1d4ed8" stroke="#1e40af" stroke-width="2"/>`;
      svg += `<text x="603" y="158" text-anchor="middle" font-size="13" font-weight="800" fill="#fff">Multi-bit Flash ADC</text>`;
      svg += `<text x="603" y="182" text-anchor="middle" font-size="11" fill="#dbeafe">Scaled Ref Vref,q</text>`;
      svg += `<text x="603" y="202" text-anchor="middle" font-size="10.5" fill="#bfdbfe">Zero Static Power!</text>`;
      info = `<strong>Passive Charge-Sharing Summer:</strong> $$V_{wq} = \\frac{\\sum C_{\\text{ff}i}X_i - C_{\\text{eld}}Y_{\\text{eld}}}{\\sum C_{\\text{ff}i} + C_{\\text{eld}} + C_p}$$`;
    } else if (blockKey === 'bp_res') {
      title = `DT Bandpass fs/4 Resonator (${isDiff ? 'Fully-Differential' : 'Single-Ended'})`;
      const Y = 155;
      svg += `<text x="58" y="${Y + 5}" font-size="14" font-weight="800" fill="#0f172a">X(z)</text>`;
      svg += `<line x1="92" y1="${Y}" x2="152" y2="${Y}" stroke="#0f172a" stroke-width="2" marker-end="url(#arrDark)"/>`;
      svg += `<circle cx="170" cy="${Y}" r="16" fill="#fff" stroke="#1d4ed8" stroke-width="2"/>`;
      svg += `<text x="170" y="${Y + 5}" text-anchor="middle" font-size="17" font-weight="700" fill="#1d4ed8">+</text>`;
      svg += `<line x1="186" y1="${Y}" x2="262" y2="${Y}" stroke="#0f172a" stroke-width="2" marker-end="url(#arrDark)"/>`;
      svg += `<rect x="266" y="${Y - 30}" width="115" height="60" rx="8" fill="#eff6ff" stroke="#1d4ed8" stroke-width="2"/>`;
      svg += `<text x="323" y="${Y + 5}" text-anchor="middle" font-size="15" font-weight="800" fill="#1d4ed8">z⁻¹ (Delay 1)</text>`;
      svg += `<line x1="381" y1="${Y}" x2="452" y2="${Y}" stroke="#0f172a" stroke-width="2" marker-end="url(#arrDark)"/>`;
      svg += `<rect x="456" y="${Y - 30}" width="115" height="60" rx="8" fill="#eff6ff" stroke="#1d4ed8" stroke-width="2"/>`;
      svg += `<text x="513" y="${Y + 5}" text-anchor="middle" font-size="15" font-weight="800" fill="#1d4ed8">z⁻¹ (Delay 2)</text>`;
      svg += `<line x1="571" y1="${Y}" x2="675" y2="${Y}" stroke="#0f172a" stroke-width="2" marker-end="url(#arrDark)"/>`;
      svg += `<text x="698" y="${Y + 5}" font-size="14" font-weight="800" fill="#0f172a">Y(z)</text>`;
      svg += `<polyline points="615,${Y} 615,260 170,260 170,${Y + 18}" fill="none" stroke="#dc2626" stroke-width="2.2" marker-end="url(#arrMaroon)"/>`;
      svg += `<rect x="335" y="244" width="122" height="32" rx="7" fill="#fef2f2" stroke="#dc2626" stroke-width="1.8"/>`;
      svg += `<text x="396" y="264" text-anchor="middle" font-size="12" font-weight="800" fill="#b91c1c">−1 (Cross-Coupled)</text>`;
      info = `<strong>Bandpass Transformation ($f_0 = f_s / 4$):</strong> $$H_{\\text{BP}}(z) = \\frac{-z^{-2}}{1 + z^{-2}} = \\frac{-1}{z^2 + 1}, \\quad \\text{Poles at } z = \\pm j$$`;
    } else {
      title = `Multi-bit Flash Quantizer + 1st-Order DWA Rotational DAC`;
      svg += `<rect x="48" y="75" width="155" height="185" rx="10" fill="#eff6ff" stroke="#1d4ed8" stroke-width="2"/>`;
      svg += `<text x="125" y="116" text-anchor="middle" font-size="13" font-weight="800" fill="#1d4ed8">3-bit Flash ADC</text>`;
      svg += `<text x="125" y="142" text-anchor="middle" font-size="11" fill="#0f172a">7× StrongARM Comp.</text>`;
      svg += `<text x="125" y="168" text-anchor="middle" font-size="11" fill="#0f172a">Thermometer k ∈ [0..7]</text>`;
      svg += `<text x="125" y="204" text-anchor="middle" font-size="11.5" font-weight="700" fill="#1d4ed8">Step Δ = 2 / 7</text>`;
      svg += `<line x1="203" y1="168" x2="268" y2="168" stroke="#0f172a" stroke-width="2.2" marker-end="url(#arrDark)"/>`;
      svg += `<rect x="272" y="75" width="185" height="185" rx="10" fill="#fffbeb" stroke="#d97706" stroke-width="2"/>`;
      svg += `<text x="364" y="114" text-anchor="middle" font-size="13" font-weight="800" fill="#b45309">1st-Order DWA Pointer</text>`;
      svg += `<text x="364" y="144" text-anchor="middle" font-size="11" fill="#0f172a">ptr[n+1] = (ptr[n]+k) mod 7</text>`;
      svg += `<text x="364" y="172" text-anchor="middle" font-size="11" fill="#0f172a">Rotates 7 DAC elements</text>`;
      svg += `<text x="364" y="206" text-anchor="middle" font-size="11" font-weight="700" fill="#059669">1st-Order Noise Shaping!</text>`;
      svg += `<line x1="457" y1="168" x2="518" y2="168" stroke="#0f172a" stroke-width="2.2" marker-end="url(#arrDark)"/>`;
      const activeIdx = isPhi1 ? [0, 1, 2] : [3, 4, 5];
      for (let i = 0; i < 7; i++) {
        const yy = 48 + i * 36;
        const on = activeIdx.includes(i);
        svg += `<rect x="524" y="${yy}" width="205" height="28" rx="6" fill="${on ? '#059669' : '#f1f5f9'}" stroke="${on ? '#047857' : '#cbd5e1'}" stroke-width="1.6"/>`;
        svg += `<text x="626" y="${yy + 18}" text-anchor="middle" font-size="11" font-weight="700" fill="${on ? '#fff' : '#64748b'}">DAC Unit #${i + 1} (R_u ± δ${i + 1}) ${on ? '● ON' : ''}</text>`;
      }
      info = `<strong>1st-Order DWA Mismatch Shaping:</strong> $$E_{\\text{DAC,DWA}}(z) \\approx (1 - z^{-1})\\,E_{\\text{mismatch}}(z)$$`;
    }

    svg += `</svg>`;
    return { svg, title, info };
  }

  return { renderFullSFG, renderBuildingBlock };
})();
