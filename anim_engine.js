/**
 * Interactive Multi-ADC & Digital Backend Real-Time Animation Engine
 * Dynamically visualizes internal operation + digital post-processing for ALL 8 ADC types:
 *   Non-Nyquist: Sigma-Delta (with CIC/Sinc Decimation & DWA), Incremental ΣΔ (Resettable CoI), NS-SAR
 *   Nyquist    : SAR (CDAC binary search), Flash (parallel ladder + encoder),
 *                Pipeline (multi-stage MDAC + digital delay alignment),
 *                Two-Step (coarse/residue/fine + overlap combiner), Dual-Slope (ramp + counter + 50/60Hz notch)
 */
var AnimEngine = window.AnimEngine = (() => {
  let canvas = null;
  let ctx = null;
  let rafId = null;
  let running = true;
  let speed = 1.0;
  let tick = 0;
  let lastTs = 0;
  let accum = 0;

  // Interactive user controls inside the animation stage
  const ctrl = {
    inputMode: 'sine',   // 'sine' | 'manual'
    manualVin: 0.37,     // -0.95 .. +0.95
    digFilter: 'sinc3',  // 'sinc3' | 'sinc4' | 'fir'
  };

  let currentCfg = null;
  let currentLang = 'en';

  // Persistent SDM + Digital Backend simulation state for smooth streaming animation
  const sdmBuf = {
    len: 180,
    u: [],
    x1: [],
    y: [],
    dwaPtr: 0,
    dwaActive: [],
    cic1: 0, cic2: 0, cic3: 0,
    decimOut: [],
    decimMarks: [],
    cycle: 0,
    intState: [0, 0, 0, 0, 0],
    prevY: 0,
  };

  // Persistent NS-SAR buffer
  const nsBuf = { len: 120, u: [], y: [], dec: [], e1: 0, e2: 0, e3: 0, cycle: 0 };

  function resetBuffers() {
    tick = 0;
    sdmBuf.u = []; sdmBuf.x1 = []; sdmBuf.y = []; sdmBuf.decimOut = []; sdmBuf.decimMarks = [];
    sdmBuf.dwaPtr = 0; sdmBuf.dwaActive = [];
    sdmBuf.cic1 = 0; sdmBuf.cic2 = 0; sdmBuf.cic3 = 0;
    sdmBuf.cycle = 0; sdmBuf.intState = [0, 0, 0, 0, 0]; sdmBuf.prevY = 0;

    nsBuf.u = []; nsBuf.y = []; nsBuf.dec = [];
    nsBuf.e1 = 0; nsBuf.e2 = 0; nsBuf.e3 = 0; nsBuf.cycle = 0;
  }

  function stepSDM(cfg) {
    const B = cfg.bits || 3;
    const levels = Math.pow(2, B);
    const nElem = levels - 1;
    const osrVis = Math.max(4, Math.min(24, Math.round((cfg.osr || 64) / 4))); // visual decimation cadence
    const L = Math.max(1, Math.min(5, cfg.order || 3));
    const isBP = cfg.bandType === 'bp';

    const n = sdmBuf.cycle++;
    const uVal = ctrl.inputMode === 'manual'
      ? ctrl.manualVin
      : (isBP ? 0.55 * Math.sin(2 * Math.PI * (0.25 + 0.012) * n) : 0.62 * Math.sin(2 * Math.PI * 0.014 * n));

    // Simple stable behavioral loop filter reflecting order L & quantizer B
    const err = uVal - sdmBuf.prevY;
    sdmBuf.intState[0] = Math.max(-1.6, Math.min(1.6, sdmBuf.intState[0] * 0.995 + 0.52 * err));
    for (let i = 1; i < L; i++) {
      sdmBuf.intState[i] = Math.max(-1.6, Math.min(1.6, sdmBuf.intState[i] * 0.995 + 0.42 * sdmBuf.intState[i - 1]));
    }
    const v = 0.85 * sdmBuf.intState[0] + (L >= 2 ? 0.45 * sdmBuf.intState[1] : 0) + (L >= 3 ? 0.25 * sdmBuf.intState[2] : 0);

    let yq = 0, code = 0;
    if (B === 1) {
      yq = v >= 0 ? 1 : -1;
      code = v >= 0 ? 1 : 0;
    } else {
      const step = 2 / nElem;
      code = Math.max(0, Math.min(nElem, Math.round((v + 1) / step)));
      yq = -1 + code * step;
    }
    sdmBuf.prevY = yq;

    // 1st-order DWA element rotation visualization
    const activeSet = [];
    if (B > 1) {
      if (cfg.dwa) {
        for (let k = 0; k < code; k++) activeSet.push((sdmBuf.dwaPtr + k) % nElem);
        sdmBuf.dwaPtr = (sdmBuf.dwaPtr + code) % nElem;
      } else {
        for (let k = 0; k < code; k++) activeSet.push(k);
      }
    } else {
      if (code === 1) activeSet.push(0);
    }
    sdmBuf.dwaActive = activeSet;

    // Digital Backend: Cascaded Sinc / FIR moving-average decimation filter
    const winLen = ctrl.digFilter === 'sinc4' ? osrVis * 2 : (ctrl.digFilter === 'fir' ? Math.round(osrVis * 1.5) : osrVis);
    sdmBuf.u.push(uVal);
    sdmBuf.x1.push(sdmBuf.intState[0]);
    sdmBuf.y.push(yq);

    // Weighted Sinc/FIR digital reconstruction
    let acc = 0, wSum = 0;
    const len = sdmBuf.y.length;
    const span = Math.min(len, Math.max(4, winLen));
    for (let k = 0; k < span; k++) {
      const tNorm = (k + 0.5) / span;
      const w = ctrl.digFilter === 'sinc4'
        ? Math.pow(Math.sin(Math.PI * tNorm), 3)
        : (ctrl.digFilter === 'fir' ? 0.54 - 0.46 * Math.cos(2 * Math.PI * tNorm) : Math.sin(Math.PI * tNorm));
      acc += sdmBuf.y[len - 1 - k] * w;
      wSum += w;
    }
    const decVal = wSum > 0 ? acc / wSum : yq;
    const isStrobe = (n % osrVis === 0);
    sdmBuf.decimOut.push(isStrobe || sdmBuf.decimOut.length === 0 ? decVal : sdmBuf.decimOut[sdmBuf.decimOut.length - 1]);
    sdmBuf.decimMarks.push(isStrobe);

    if (sdmBuf.u.length > sdmBuf.len) {
      sdmBuf.u.shift(); sdmBuf.x1.shift(); sdmBuf.y.shift();
      sdmBuf.decimOut.shift(); sdmBuf.decimMarks.shift();
    }
  }

  function stepNSSAR(cfg) {
    const st = (cfg.structs && cfg.structs.nssar) || MultiADCEngine.getDefaultStruct('nssar');
    const B = st.sarBits || 10;
    const ord = st.nsOrder || 2;
    const osrVis = Math.max(4, Math.min(16, Math.round((cfg.nyq.osr || 16) / 2)));
    const levels = Math.pow(2, Math.min(6, B)); // visual quantization step
    const lsb = 2 / levels;

    const n = nsBuf.cycle++;
    const uVal = ctrl.inputMode === 'manual' ? ctrl.manualVin : 0.65 * Math.sin(2 * Math.PI * 0.02 * n);
    let fb = ord === 1 ? 0.85 * nsBuf.e1 : (ord === 2 ? 1.5 * nsBuf.e1 - 0.65 * nsBuf.e2 : 1.9 * nsBuf.e1 - 1.3 * nsBuf.e2 + 0.32 * nsBuf.e3);
    const v = Math.max(-1, Math.min(1 - lsb, uVal + fb));
    const yq = -1 + (Math.floor((v + 1) / lsb) + 0.5) * lsb;
    nsBuf.e3 = nsBuf.e2; nsBuf.e2 = nsBuf.e1; nsBuf.e1 = yq - v;

    nsBuf.u.push(uVal);
    nsBuf.y.push(yq);
    const span = Math.min(nsBuf.y.length, osrVis);
    let s = 0;
    for (let k = 0; k < span; k++) s += nsBuf.y[nsBuf.y.length - 1 - k];
    nsBuf.dec.push(s / span);
    if (nsBuf.u.length > nsBuf.len) { nsBuf.u.shift(); nsBuf.y.shift(); nsBuf.dec.shift(); }
  }

  // ==================== DRAWING HELPERS ====================
  function drawPanel(x, y, w, h, title, accent = '#1d4ed8') {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.fillRect(x + 1, y + 8, 3.5, 14);
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 11.5px Inter, sans-serif';
    ctx.fillText(title, x + 11, y + 19);
  }

  function drawWave(x, y, w, h, arr, color, minV = -1.15, maxV = 1.15, stepMode = false, lw = 2) {
    if (!arr || arr.length < 2) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.beginPath();
    for (let i = 0; i < arr.length; i++) {
      const px = x + (i / (arr.length - 1)) * w;
      const norm = (Math.max(minV, Math.min(maxV, arr[i])) - minV) / (maxV - minV);
      const py = y + h * (1 - norm);
      if (i === 0) ctx.moveTo(px, py);
      else if (stepMode) { ctx.lineTo(px, prevY); ctx.lineTo(px, py); }
      else ctx.lineTo(px, py);
      var prevY = py;
    }
    ctx.stroke();
  }

  // ==================== 1. SIGMA-DELTA + DIGITAL BACKEND ANIMATION ====================
  function renderSDM(W, H, cfg) {
    const isZh = currentLang === 'zh';
    const B = cfg.bits || 3;
    const nElem = Math.pow(2, B) - 1;
    const L = cfg.order || 3;
    const hasCT = cfg.stages && cfg.stages.some((s) => s.type === 'ct');
    const domStr = cfg.stages ? cfg.stages.map((s) => s.type.toUpperCase()).join('+') : cfg.domain.toUpperCase();

    // Header strip
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 13px Inter, sans-serif';
    ctx.fillText(
      isZh
        ? `ΣΔ 调制器 (L=${L}, ${domStr}, ${B}-bit, OSR=${cfg.osr}) 与数字后端抽取滤波器实时协作演示`
        : `Live ΣΔ Modulator (L=${L}, ${domStr}, ${B}-bit, OSR=${cfg.osr}) + Digital Decimation Backend Collaboration`,
      16, 22
    );

    // Panel 1 (Top-Left): Analog Input U(t) & 1st Integrator State X1
    drawPanel(14, 34, 468, 132,
      isZh ? `1. 模拟前端：输入 U(t) 与第 1 级 ${hasCT ? 'CT 连续积分' : 'DT 开关电容积分'} 状态` : `1. Analog Modulator Front-End: Input U(t) & Stage-1 (${hasCT ? 'CT Continuous' : 'DT Switched-Cap'})`,
      '#d97706');
    // Zero axis
    ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(24, 108); ctx.lineTo(472, 108); ctx.stroke();
    drawWave(24, 62, 448, 92, sdmBuf.u, '#1d4ed8', -1.2, 1.2, false, 2.2);
    drawWave(24, 62, 448, 92, sdmBuf.x1, '#d97706', -1.6, 1.6, !hasCT, 1.5);
    ctx.font = '600 10.5px JetBrains Mono, monospace';
    ctx.fillStyle = '#1d4ed8'; ctx.fillText('— Vin U(t)', 310, 52);
    ctx.fillStyle = '#d97706'; ctx.fillText(`— Int1 X1 (${hasCT ? 'CT Ramp' : 'DT Step'})`, 382, 52);

    // Panel 2 (Bottom-Left): Quantizer Bitstream Y[n] + Live DWA Pointer
    drawPanel(14, 176, 468, 170,
      isZh ? `2. ${B}-bit 量化器高速码流 Y[n] @ Fs 与 ${cfg.dwa && B > 1 ? '1 阶 DWA 单元旋转指针' : '静态 DAC 单元'}` : `2. ${B}-bit Quantizer Bitstream Y[n] @ Fs + ${cfg.dwa && B > 1 ? '1st-Order DWA Element Pointer' : 'Static DAC Elements'}`,
      '#dc2626');
    drawWave(24, 206, 448, 76, sdmBuf.y, '#dc2626', -1.2, 1.2, true, 1.8);

    // Live DWA Thermometer Element Array bar
    const maxDraw = Math.min(nElem, 31);
    const barW = Math.min(26, Math.floor(420 / Math.max(1, maxDraw)) - 3);
    const startX = 28;
    const barY = 302;
    ctx.fillStyle = '#475569'; ctx.font = '600 10px JetBrains Mono, monospace';
    ctx.fillText(`DAC Units (${nElem}) • DWA Ptr = ${sdmBuf.dwaPtr} • ${cfg.dwa && B > 1 ? 'ROTATING (Mismatch Shaped)' : 'STATIC'}`, startX, 296);
    for (let i = 0; i < maxDraw; i++) {
      const on = sdmBuf.dwaActive.includes(i);
      const isPtr = (i === sdmBuf.dwaPtr && cfg.dwa && B > 1);
      ctx.fillStyle = on ? '#dc2626' : '#f1f5f9';
      ctx.strokeStyle = isPtr ? '#1d4ed8' : '#cbd5e1';
      ctx.lineWidth = isPtr ? 2.2 : 1;
      ctx.beginPath();
      ctx.roundRect(startX + i * (barW + 3), barY, barW, 24, 4);
      ctx.fill(); ctx.stroke();
      if (barW >= 16) {
        ctx.fillStyle = on ? '#fff' : '#64748b';
        ctx.font = '700 9px JetBrains Mono, monospace';
        ctx.fillText(String(i), startX + i * (barW + 3) + 5, barY + 15);
      }
    }

    // Animated Data-Flow Bridge Arrow between Analog Modulator & Digital Backend
    const pulseX = 485 + ((tick * 2) % 24);
    ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(484, 240); ctx.lineTo(516, 240); ctx.stroke();
    ctx.fillStyle = '#1d4ed8';
    ctx.beginPath(); ctx.arc(pulseX, 240, 4, 0, Math.PI * 2); ctx.fill();

    // Panel 3 (Top-Right): Digital Backend Pipeline (Sinc^k CIC + Downsampler ↓OSR)
    const fLabel = ctrl.digFilter === 'sinc4' ? 'Sinc⁴ (CIC-4)' : (ctrl.digFilter === 'fir' ? 'Halfband FIR' : 'Sinc³ (CIC-3)');
    drawPanel(518, 34, 448, 132,
      isZh ? `3. 数字后端协作：${fLabel} 抽取滤波器 + ↓OSR 降采样` : `3. Digital DSP Backend: ${fLabel} Decimation Filter + ↓OSR`,
      '#059669');
    const blocks = [
      { x: 532, w: 96, t1: 'Y[n] @ Fs', t2: `${B}-bit Stream`, fc: '#fef2f2', ec: '#dc2626' },
      { x: 644, w: 108, t1: fLabel, t2: 'Lowpass LPF', fc: '#ecfdf5', ec: '#059669' },
      { x: 768, w: 84, t1: `↓ ${cfg.osr}`, t2: 'Downsample', fc: '#eff6ff', ec: '#1d4ed8' },
      { x: 868, w: 86, t1: 'Dout[k]', t2: 'High ENOB', fc: '#1d4ed8', ec: '#1e40af', tc: '#fff' },
    ];
    blocks.forEach((b, idx) => {
      const lit = (Math.floor(tick / 6) % 4) === idx;
      ctx.fillStyle = b.fc;
      ctx.strokeStyle = lit ? '#f59e0b' : b.ec;
      ctx.lineWidth = lit ? 3 : 1.8;
      ctx.beginPath(); ctx.roundRect(b.x, 70, b.w, 58, 7); ctx.fill(); ctx.stroke();
      ctx.fillStyle = b.tc || '#0f172a';
      ctx.font = '700 11px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(b.t1, b.x + b.w / 2, 95);
      ctx.fillStyle = b.tc ? '#dbeafe' : b.ec;
      ctx.font = '600 9.5px JetBrains Mono, monospace';
      ctx.fillText(b.t2, b.x + b.w / 2, 113);
      ctx.textAlign = 'left';
      if (idx < blocks.length - 1) {
        ctx.strokeStyle = '#64748b'; ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.moveTo(b.x + b.w, 99); ctx.lineTo(blocks[idx + 1].x - 2, 99); ctx.stroke();
      }
    });
    const lastMark = sdmBuf.decimMarks[sdmBuf.decimMarks.length - 1];
    ctx.fillStyle = lastMark ? '#059669' : '#64748b';
    ctx.font = '700 10px JetBrains Mono, monospace';
    ctx.fillText(
      `Clk #${sdmBuf.cycle} | Decimation Strobe: ${lastMark ? '● LATCHED NEW SAMPLE' : '○ Accumulating...'}`,
      532, 150
    );

    // Panel 4 (Bottom-Right): Reconstructed High-Res Digital Output vs. Original Input
    drawPanel(518, 176, 448, 170,
      isZh ? '4. 数字后端滤波重建输出 Dout[k]（量化噪声已被滤除）' : '4. Reconstructed Digital Output Dout[k] (Shaped Noise Filtered Out)',
      '#059669');
    ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(528, 268); ctx.lineTo(956, 268); ctx.stroke();
    // Draw decimation strobe ticks
    for (let i = 0; i < sdmBuf.decimMarks.length; i++) {
      if (sdmBuf.decimMarks[i]) {
        const px = 528 + (i / Math.max(1, sdmBuf.decimMarks.length - 1)) * 428;
        ctx.strokeStyle = 'rgba(5, 150, 105, 0.25)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(px, 212); ctx.lineTo(px, 324); ctx.stroke();
      }
    }
    drawWave(528, 212, 428, 112, sdmBuf.u, 'rgba(29, 78, 216, 0.35)', -1.2, 1.2, false, 2);
    drawWave(528, 212, 428, 112, sdmBuf.decimOut, '#059669', -1.2, 1.2, true, 2.4);
    ctx.font = '600 10.5px JetBrains Mono, monospace';
    ctx.fillStyle = 'rgba(29, 78, 216, 0.7)'; ctx.fillText('— Ideal Vin', 748, 196);
    ctx.fillStyle = '#059669'; ctx.fillText('— Dout[k] (Filtered)', 836, 196);
  }

  // ==================== 2. SAR ADC ANIMATION ====================
  function renderSAR(W, H, cfg) {
    const isZh = currentLang === 'zh';
    const st = (cfg.structs && cfg.structs.sar) || MultiADCEngine.getDefaultStruct('sar');
    const B = Math.max(4, Math.min(12, cfg.nyq.bits || 12));
    const totalCycles = B + 2; // 1 sample + B bit trials + 1 output latch
    const phase = Math.floor(tick / 14) % totalCycles;
    const vin = ctrl.inputMode === 'manual' ? ctrl.manualVin : 0.68 * Math.sin(tick * 0.015);

    ctx.fillStyle = '#0f172a'; ctx.font = '700 13px Inter, sans-serif';
    ctx.fillText(
      isZh
        ? `SAR ADC 逐次逼近二分搜索动画 (${B}-bit • ${st.dacTopo.toUpperCase()} CDAC • ${st.switchScheme} • +${st.redundancy}b 冗余)`
        : `SAR ADC Binary Search & CDAC Switching Animation (${B}-bit • ${st.dacTopo.toUpperCase()} • ${st.switchScheme} • +${st.redundancy}b Red.)`,
      16, 22
    );

    // Run binary search up to current bit trial `phase`
    let dacV = 0;
    const trail = [0];
    const bits = [];
    for (let b = 0; b < B; b++) {
      if (b < phase) {
        const w = Math.pow(0.5, b + 1);
        const bit = vin >= dacV ? 1 : 0;
        bits.push(bit);
        dacV += bit ? w : -w;
        trail.push(dacV);
      } else {
        bits.push(null);
      }
    }

    // Left Panel: Binary Search Convergence Waveform
    drawPanel(14, 36, 530, 306,
      isZh ? '1. 二分搜索收敛轨迹 (Vdac 逐步逼近 Vin)' : '1. Binary Search Convergence (Vdac Converging to Vin)',
      '#1d4ed8');
    const gx = 54, gy = 74, gw = 468, gh = 224;
    const yOf = (v) => gy + gh * (1 - (v + 1) / 2);
    ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1;
    [-1, -0.5, 0, 0.5, 1].forEach((lv) => {
      const yy = yOf(lv);
      ctx.beginPath(); ctx.moveTo(gx, yy); ctx.lineTo(gx + gw, yy); ctx.stroke();
      ctx.fillStyle = '#64748b'; ctx.font = '10px JetBrains Mono, monospace';
      ctx.fillText(lv.toFixed(1), 22, yy + 3);
    });
    // Vin horizontal target line
    ctx.strokeStyle = '#059669'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(gx, yOf(vin)); ctx.lineTo(gx + gw, yOf(vin)); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#059669'; ctx.font = '700 11px JetBrains Mono, monospace';
    ctx.fillText(`Vin = ${vin.toFixed(3)} V`, gx + gw - 115, yOf(vin) - 7);

    // Stepped Vdac trajectory
    ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 2.6; ctx.beginPath();
    for (let i = 0; i < trail.length; i++) {
      const px = gx + (i / B) * gw;
      const py = yOf(trail[i]);
      if (i === 0) ctx.moveTo(px, py);
      else { ctx.lineTo(px, prevPy); ctx.lineTo(px, py); }
      var prevPy = py;
    }
    ctx.stroke();
    trail.forEach((v, i) => {
      const px = gx + (i / B) * gw, py = yOf(v);
      ctx.fillStyle = i === trail.length - 1 ? '#dc2626' : '#1d4ed8';
      ctx.beginPath(); ctx.arc(px, py, i === trail.length - 1 ? 5.5 : 3.5, 0, Math.PI * 2); ctx.fill();
    });
    ctx.fillStyle = '#475569'; ctx.font = '10.5px JetBrains Mono, monospace';
    ctx.fillText(`Cycle: ${phase === 0 ? 'SAMPLE (S/H)' : (phase <= B ? `BIT TRIAL b${B - phase} (Comparator)` : 'LATCH OUTPUT')}`, gx, 326);

    // Right Panel: Live CDAC Switch Array + SAR Register
    drawPanel(558, 36, 408, 306,
      isZh ? `2. ${st.dacTopo.toUpperCase()} CDAC 电容切换与 SAR 数字寄存器` : `2. ${st.dacTopo.toUpperCase()} CDAC Switches & SAR Register`,
      '#059669');
    const nShow = Math.min(B, 10);
    const cw = Math.floor(368 / nShow) - 4;
    for (let i = 0; i < nShow; i++) {
      const bx = 576 + i * (cw + 4);
      const bVal = bits[i];
      const active = (phase - 1 === i);
      ctx.fillStyle = bVal === 1 ? '#1d4ed8' : (bVal === 0 ? '#fef2f2' : '#f8fafc');
      ctx.strokeStyle = active ? '#f59e0b' : (bVal === 1 ? '#1e40af' : '#cbd5e1');
      ctx.lineWidth = active ? 2.6 : 1.2;
      ctx.beginPath(); ctx.roundRect(bx, 86, cw, 54, 5); ctx.fill(); ctx.stroke();
      ctx.fillStyle = bVal === 1 ? '#fff' : '#0f172a';
      ctx.font = '700 12px JetBrains Mono, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(bVal === null ? '?' : String(bVal), bx + cw / 2, 118);
      ctx.fillStyle = '#64748b'; ctx.font = '9px JetBrains Mono, monospace';
      ctx.fillText(`b${B - 1 - i}`, bx + cw / 2, 79);
      ctx.fillText(bVal === 1 ? 'V+' : (bVal === 0 ? 'V−' : 'cm'), bx + cw / 2, 154);
      ctx.textAlign = 'left';
    }
    const errMv = ((vin - dacV) * 1000).toFixed(2);
    ctx.fillStyle = '#0f172a'; ctx.font = '700 11.5px JetBrains Mono, monospace';
    ctx.fillText(`Vdac = ${dacV.toFixed(4)} V`, 576, 198);
    ctx.fillText(`Residue (Vin − Vdac) = ${errMv} mV`, 576, 222);
    ctx.fillStyle = '#1d4ed8';
    ctx.fillText(`Digital Code: ${bits.map((b) => (b === null ? '_' : b)).join('')}`, 576, 250);
    ctx.fillStyle = '#059669'; ctx.font = '600 11px Inter, sans-serif';
    ctx.fillText(
      st.redundancy > 0
        ? `Digital Backend: +${st.redundancy}-bit Sub-Radix Error Correction ACTIVE`
        : 'Digital Backend: Direct Binary Weight Readout',
      576, 286
    );
  }

  // ==================== 3. PIPELINE ADC ANIMATION ====================
  function renderPipeline(W, H, cfg) {
    const isZh = currentLang === 'zh';
    const st = (cfg.structs && cfg.structs.pipeline) || MultiADCEngine.getDefaultStruct('pipeline');
    const stages = st.stages || [1.5, 1.5, 1.5, 1.5];
    const nSt = stages.length;
    const clk = Math.floor(tick / 18);

    ctx.fillStyle = '#0f172a'; ctx.font = '700 13px Inter, sans-serif';
    ctx.fillText(
      isZh
        ? `Pipeline ADC 流水线并行处理与数字延时对齐动画 (${nSt} 级 + ${st.backendBits}b Backend • 冗余纠错: ${st.digCorr ? 'ON' : 'OFF'})`
        : `Pipeline ADC Concurrent Stage Flow & Digital Delay Alignment (${nSt} Stages + ${st.backendBits}b Backend • Dig. Corr: ${st.digCorr ? 'ON' : 'OFF'})`,
      16, 22
    );

    // Top Panel: Live Concurrent Sample Packets flowing through MDAC stages
    drawPanel(14, 36, 952, 160,
      isZh ? '1. 多级 MDAC 并发流水线（每周期同时处理不同采样点，吞吐率 = 1 Sample/Clk）' : '1. Concurrent Multi-Stage MDAC Pipeline (1 Sample Output Every Clock Cycle)',
      '#059669');
    const colors = ['#1d4ed8', '#059669', '#d97706', '#dc2626', '#7c3aed', '#0891b2'];
    const totalCols = nSt + 1;
    const bw = Math.min(130, Math.floor(860 / totalCols) - 16);
    const gap = Math.floor((900 - bw * totalCols) / Math.max(1, totalCols));

    for (let i = 0; i < totalCols; i++) {
      const bx = 34 + i * (bw + gap);
      const isBack = i === nSt;
      const sampleId = clk - i;
      const col = colors[((sampleId % colors.length) + colors.length) % colors.length];
      const phaseTxt = (clk + i) % 2 === 0 ? 'Φ1 Sample' : 'Φ2 Amplify';

      ctx.fillStyle = isBack ? '#eff6ff' : '#f8fafc';
      ctx.strokeStyle = isBack ? '#1d4ed8' : '#059669';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.roundRect(bx, 72, bw, 74, 7); ctx.fill(); ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillStyle = '#0f172a'; ctx.font = '700 11px Inter, sans-serif';
      ctx.fillText(isBack ? `Backend ${st.backendBits}b` : `Stg ${i + 1} (${stages[i]}b)`, bx + bw / 2, 92);
      ctx.fillStyle = '#64748b'; ctx.font = '600 9.5px JetBrains Mono, monospace';
      ctx.fillText(isBack ? 'Flash' : `${Math.pow(2, Math.floor(stages[i]))}× MDAC • ${phaseTxt}`, bx + bw / 2, 108);

      // Moving colored sample packet pill inside each stage
      if (sampleId >= 0) {
        ctx.fillStyle = col;
        ctx.beginPath(); ctx.roundRect(bx + 12, 118, bw - 24, 20, 10); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.font = '700 10px JetBrains Mono, monospace';
        ctx.fillText(`S#${sampleId}`, bx + bw / 2, 132);
      }
      ctx.textAlign = 'left';
      if (i < totalCols - 1) {
        ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(bx + bw, 109); ctx.lineTo(bx + bw + gap - 2, 109); ctx.stroke();
      }
    }

    // Bottom Panel: Digital Backend Delay-Alignment Shift Registers & 1.5b Redundancy Adder
    drawPanel(14, 206, 952, 136,
      isZh ? '2. 数字后端协作：移位寄存器延时对齐 + 1.5b/级 冗余纠错加法器' : '2. Digital Backend: Shift-Register Delay Alignment + Redundancy Error Correction Adder',
      '#1d4ed8');
    for (let i = 0; i < totalCols; i++) {
      const bx = 34 + i * (bw + gap);
      const delays = totalCols - 1 - i;
      ctx.fillStyle = '#eff6ff'; ctx.strokeStyle = '#93c5fd'; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.roundRect(bx, 240, bw, 36, 5); ctx.fill(); ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillStyle = '#1e40af'; ctx.font = '700 10.5px JetBrains Mono, monospace';
      ctx.fillText(delays > 0 ? `z⁻${delays} Delay` : '0 Delay', bx + bw / 2, 262);
      ctx.textAlign = 'left';
    }
    const outId = Math.max(0, clk - nSt);
    const outCol = colors[outId % colors.length];
    ctx.fillStyle = outCol;
    ctx.beginPath(); ctx.roundRect(180, 290, 600, 34, 8); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '700 12px JetBrains Mono, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(
      `Aligned Digital Output Sample S#${outId} → ${MultiADCEngine.getEffectiveBits('pipeline', { ...cfg.nyq, struct: st })}-bit Calibrated Code (${st.digCorr ? 'Overlap Redundancy Corrected' : 'Raw'})`,
      480, 311
    );
    ctx.textAlign = 'left';
  }

  // ==================== 4. FLASH ADC ANIMATION ====================
  function renderFlash(W, H, cfg) {
    const isZh = currentLang === 'zh';
    const st = (cfg.structs && cfg.structs.flash) || MultiADCEngine.getDefaultStruct('flash');
    const B = Math.min(8, Math.max(4, cfg.nyq.bits || 6));
    const vin = ctrl.inputMode === 'manual' ? ctrl.manualVin : 0.85 * Math.sin(tick * 0.04);
    const norm = (vin + 1) / 2; // 0..1

    ctx.fillStyle = '#0f172a'; ctx.font = '700 13px Inter, sans-serif';
    ctx.fillText(
      isZh
        ? `Flash ADC 单周期全并行比较与数字编码动画 (${B}-bit • ${st.folding}× Folding • ${st.interp}× Interp • ${st.encoder.toUpperCase()})`
        : `Flash ADC Single-Cycle Parallel Comparison & Encoder (${B}-bit • ${st.folding}× Folding • ${st.interp}× Interp • ${st.encoder.toUpperCase()})`,
      16, 22
    );

    drawPanel(14, 36, 480, 306, isZh ? '1. 电阻梯与并行比较器阵列（单周期同时判决）' : '1. Resistor Ladder & Parallel Comparators (1-Cycle)', '#d97706');
    const nVis = 15;
    const rowH = 16.5;
    let therm = '';
    for (let i = 0; i < nVis; i++) {
      const thresh = (nVis - i) / (nVis + 1);
      const y = 68 + i * rowH;
      const high = norm >= thresh;
      therm += high ? '1' : '0';
      ctx.fillStyle = high ? '#059669' : '#e2e8f0';
      ctx.fillRect(150, y, 220, 12);
      ctx.fillStyle = '#334155'; ctx.font = '600 9.5px JetBrains Mono, monospace';
      ctx.fillText(`Vref${String(nVis - i).padStart(2, '0')}`, 32, y + 10);
      ctx.fillStyle = high ? '#059669' : '#94a3b8';
      ctx.fillText(high ? '1 (HIGH)' : '0 (LOW)', 386, y + 10);
    }
    // Live Vin bar marker
    const vinY = 68 + (1 - norm) * (nVis * rowH);
    ctx.strokeStyle = '#dc2626'; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(95, vinY); ctx.lineTo(465, vinY); ctx.stroke();
    ctx.fillStyle = '#dc2626'; ctx.font = '700 10.5px JetBrains Mono, monospace';
    ctx.fillText(`Vin = ${vin.toFixed(2)}V`, 96, Math.max(62, vinY - 4));

    drawPanel(510, 36, 456, 306, isZh ? `2. 数字后端：${st.encoder.toUpperCase()} 温度计码→二进制编码器` : `2. Digital Backend: ${st.encoder.toUpperCase()} Thermometer-to-Binary`, '#1d4ed8');
    const code = Math.max(0, Math.min(Math.pow(2, B) - 1, Math.floor(norm * Math.pow(2, B))));
    const binStr = code.toString(2).padStart(B, '0');
    ctx.fillStyle = '#334155'; ctx.font = '700 11.5px JetBrains Mono, monospace';
    ctx.fillText(`Thermometer Code (15-tap preview):`, 532, 96);
    ctx.fillStyle = '#059669'; ctx.font = '700 14px JetBrains Mono, monospace';
    ctx.fillText(therm, 532, 122);

    ctx.fillStyle = '#1d4ed8';
    ctx.beginPath(); ctx.roundRect(532, 152, 408, 66, 8); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '700 14px JetBrains Mono, monospace';
    ctx.fillText(`${st.encoder.toUpperCase()} Bubble-Error-Free Encoder`, 554, 180);
    ctx.font = '700 18px JetBrains Mono, monospace';
    ctx.fillText(`D[${B - 1}:0] = ${binStr}  (Dec: ${code})`, 554, 206);

    ctx.fillStyle = '#475569'; ctx.font = '600 11px Inter, sans-serif';
    const nPre = Math.max(2, Math.ceil((Math.pow(2, B) - 1) / ((st.folding || 1) * (st.interp || 1))));
    ctx.fillText(`Pre-Amps Required: ${nPre}  (vs. ${Math.pow(2, B) - 1} raw comparators)`, 532, 260);
    ctx.fillText(`Front-End: ${st.preamp === 'avg' ? 'Pre-Amp + Resistive Averaging (Lower DNL)' : 'Dynamic Latch Only (Ultra-Low Power)'}`, 532, 286);
  }

  // ==================== 5. TWO-STEP ADC ANIMATION ====================
  function renderTwoStep(W, H, cfg) {
    const isZh = currentLang === 'zh';
    const st = (cfg.structs && cfg.structs.twostep) || MultiADCEngine.getDefaultStruct('twostep');
    const n1 = st.coarseBits || 5, n2 = st.fineBits || 6, ov = st.overlap || 1;
    const stepIdx = Math.floor(tick / 28) % 4; // 0:Coarse, 1:Sub-DAC & Residue, 2:Fine Quant, 3:Digital Combine
    const vin = ctrl.inputMode === 'manual' ? ctrl.manualVin : 0.62 * Math.sin(tick * 0.012);

    const cLevels = Math.pow(2, n1);
    const cCode = Math.max(0, Math.min(cLevels - 1, Math.floor(((vin + 1) / 2) * cLevels)));
    const vDac = -1 + ((cCode + 0.5) * 2) / cLevels;
    const resAmp = Math.max(-1, Math.min(1, (vin - vDac) * Math.pow(2, Math.max(1, n1 - ov))));
    const fCode = Math.max(0, Math.min(Math.pow(2, n2) - 1, Math.floor(((resAmp + 1) / 2) * Math.pow(2, n2))));

    ctx.fillStyle = '#0f172a'; ctx.font = '700 13px Inter, sans-serif';
    ctx.fillText(
      isZh
        ? `Two-Step ADC 两步转换与数字重叠合并动画 (${n1}b Coarse + ${n2}b ${st.fineArch.toUpperCase()} Fine − ${ov}b Overlap)`
        : `Two-Step ADC Phase-by-Phase Conversion & Digital Overlap Combiner (${n1}b Coarse + ${n2}b ${st.fineArch.toUpperCase()} − ${ov}b Overlap)`,
      16, 22
    );

    const cards = [
      { title: `Phase 1: Coarse Flash (${n1}b)`, val: `MSB = ${cCode.toString(2).padStart(n1, '0')}`, sub: `Vin = ${vin.toFixed(3)} V`, col: '#1d4ed8' },
      { title: `Phase 2: Sub-DAC & ${Math.pow(2, Math.max(1, n1 - ov))}× Amp`, val: `Vres = ${resAmp.toFixed(3)} V`, sub: `Vdac = ${vDac.toFixed(3)} V`, col: '#d97706' },
      { title: `Phase 3: Fine ${st.fineArch.toUpperCase()} (${n2}b)`, val: `LSB = ${fCode.toString(2).padStart(n2, '0')}`, sub: st.fineArch === 'sar' ? 'Low-Power CDAC' : 'Parallel Flash', col: '#059669' },
      { title: `Phase 4: Digital Combiner`, val: `${n1 + n2 - ov}-bit Out`, sub: `${ov}-bit Overlap Corr.`, col: '#7c3aed' },
    ];
    cards.forEach((c, idx) => {
      const bx = 18 + idx * 238;
      const active = stepIdx === idx;
      ctx.fillStyle = active ? '#eff6ff' : '#ffffff';
      ctx.strokeStyle = active ? c.col : '#cbd5e1';
      ctx.lineWidth = active ? 3 : 1.4;
      ctx.beginPath(); ctx.roundRect(bx, 48, 222, 130, 8); ctx.fill(); ctx.stroke();
      ctx.fillStyle = c.col; ctx.font = '700 11.5px Inter, sans-serif';
      ctx.fillText(c.title, bx + 12, 74);
      ctx.fillStyle = '#0f172a'; ctx.font = '700 15px JetBrains Mono, monospace';
      ctx.fillText(c.val, bx + 12, 118);
      ctx.fillStyle = '#64748b'; ctx.font = '600 11px JetBrains Mono, monospace';
      ctx.fillText(c.sub, bx + 12, 148);
    });

    // Bottom visual zoom-in bar: Coarse Window -> Amplified Residue
    drawPanel(14, 198, 952, 144, isZh ? '残差放大视窗（将 1 个粗量化区间放大至满量程供细量化解析）' : 'Residue Amplification Zoom (Expands Coarse Residue to Full Scale for Fine Quantizer)', '#059669');
    ctx.fillStyle = '#e2e8f0'; ctx.fillRect(40, 248, 890, 22);
    const cX = 40 + ((vin + 1) / 2) * 890;
    ctx.fillStyle = '#1d4ed8'; ctx.fillRect(Math.max(40, cX - 18), 246, 36, 26);
    ctx.fillStyle = '#059669'; ctx.fillRect(40, 294, 890, 22);
    const fX = 40 + ((resAmp + 1) / 2) * 890;
    ctx.fillStyle = '#dc2626'; ctx.beginPath(); ctx.arc(fX, 305, 8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#0f172a'; ctx.font = '600 11px JetBrains Mono, monospace';
    ctx.fillText(`Coarse Bin Window → Amplified ×2^${Math.max(1, n1 - ov)} → Fine Position = ${resAmp.toFixed(3)} V`, 40, 334);
  }

  // ==================== 6. DUAL-SLOPE ADC ANIMATION ====================
  function renderDualSlope(W, H, cfg) {
    const isZh = currentLang === 'zh';
    const st = (cfg.structs && cfg.structs.dualslope) || MultiADCEngine.getDefaultStruct('dualslope');
    const vin = Math.abs(ctrl.inputMode === 'manual' ? ctrl.manualVin : 0.55 + 0.3 * Math.sin(tick * 0.01));
    const tNorm = (tick % 180) / 180; // 0..1 across full cycle
    const t1End = 0.5;
    const t2Dur = Math.max(0.08, Math.min(0.45, 0.45 * vin));
    const t2End = t1End + t2Dur;

    ctx.fillStyle = '#0f172a'; ctx.font = '700 13px Inter, sans-serif';
    ctx.fillText(
      isZh
        ? `${st.slopeMode.toUpperCase()} 积分型 ADC 斜坡积分与数字计数器动画 (工频抑制: ${st.mainsRej} • Auto-Zero: ${st.autoZero ? 'ON' : 'OFF'})`
        : `${st.slopeMode.toUpperCase()} Integrating ADC Ramp & Digital Counter Animation (Mains Notch: ${st.mainsRej} • Auto-Zero: ${st.autoZero ? 'ON' : 'OFF'})`,
      16, 22
    );

    drawPanel(14, 36, 952, 306,
      isZh ? '积分器输出波形 Vint(t)：固定时间 T1 正积分 Vin → 恒流 −Vref 反积分计时 T2（RC 误差完全抵消）' : 'Integrator Output Vint(t): Fixed T1 Integrate Vin → De-Integrate −Vref for T2 (RC Error Cancels)',
      '#1d4ed8');
    const gx = 56, gy = 76, gw = 870, gh = 200;
    const baseY = gy + gh;
    ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(gx, baseY); ctx.lineTo(gx + gw, baseY); ctx.stroke();

    const peakY = baseY - gh * 0.85 * vin;
    const xT1 = gx + gw * t1End;
    const xT2 = gx + gw * t2End;

    // Draw full triangle outline
    ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 2; ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(gx, baseY); ctx.lineTo(xT1, peakY); ctx.lineTo(xT2, baseY); ctx.stroke();
    ctx.setLineDash([]);

    // Draw live animated ramp progress
    const curX = gx + gw * tNorm;
    let curY = baseY;
    let phaseStr = 'IDLE / AUTO-ZERO';
    if (tNorm <= t1End) {
      curY = baseY - (baseY - peakY) * (tNorm / t1End);
      phaseStr = `T1: INTEGRATING Vin (${(tNorm / t1End * 100).toFixed(0)}%)`;
    } else if (tNorm <= t2End) {
      curY = peakY + (baseY - peakY) * ((tNorm - t1End) / t2Dur);
      phaseStr = `T2: DE-INTEGRATING −Vref & COUNTING`;
    } else {
      curY = baseY;
      phaseStr = `ZERO-CROSSING LATCHED! Dout = (T2/T1)·2^N`;
    }
    ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(gx, baseY);
    if (tNorm <= t1End) ctx.lineTo(curX, curY);
    else if (tNorm <= t2End) { ctx.lineTo(xT1, peakY); ctx.lineTo(curX, curY); }
    else { ctx.lineTo(xT1, peakY); ctx.lineTo(xT2, baseY); }
    ctx.stroke();

    ctx.fillStyle = '#dc2626';
    ctx.beginPath(); ctx.arc(Math.min(curX, xT2), curY, 6, 0, Math.PI * 2); ctx.fill();

    const maxCnt = Math.pow(2, cfg.nyq.bits || 14);
    const liveCnt = tNorm <= t1End ? 0 : Math.min(Math.round(vin * maxCnt), Math.round(((tNorm - t1End) / t1End) * maxCnt));
    ctx.fillStyle = '#0f172a'; ctx.font = '700 12px JetBrains Mono, monospace';
    ctx.fillText(`Phase: ${phaseStr}  |  Digital Counter = ${liveCnt} / ${maxCnt}`, gx, 316);
  }

  // ==================== 7. INCREMENTAL SIGMA-DELTA (IADC) ANIMATION ====================
  function renderIADC(W, H, cfg) {
    const isZh = currentLang === 'zh';
    const st = (cfg.structs && cfg.structs.iadc) || MultiADCEngine.getDefaultStruct('iadc');
    const L = st.iadcOrder || 2;
    const M = 32; // visual cycle count
    const mCur = Math.floor(tick / 4) % (M + 6);
    const isReset = mCur >= M;
    const vin = ctrl.inputMode === 'manual' ? ctrl.manualVin : 0.45;

    ctx.fillStyle = '#0f172a'; ctx.font = '700 13px Inter, sans-serif';
    ctx.fillText(
      isZh
        ? `Incremental ΣΔ (IADC) 周期复位与 CoI/Sinc 数字累加动画 (L=${L}, ${st.iadcDomain.toUpperCase()}, ${st.iadcBits}-bit, ${st.decimFilter.toUpperCase()})`
        : `Incremental ΣΔ (IADC) Periodic Reset & Digital CoI/Sinc Accumulation (L=${L}, ${st.iadcDomain.toUpperCase()}, ${st.iadcBits}-bit, ${st.decimFilter.toUpperCase()})`,
      16, 22
    );

    drawPanel(14, 36, 952, 306,
      isZh ? `每 M=${cfg.nyq.osr} 周期同步复位模拟积分器与数字后端累加器（实现零延迟多通道复用）` : `Synchronized Analog + Digital Reset Every M=${cfg.nyq.osr} Cycles (Zero-Latency MUX Conversion)`,
      isReset ? '#dc2626' : '#1d4ed8');
    const gx = 52, gy = 82, gw = 874, gh = 180;
    ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(gx, gy + gh); ctx.lineTo(gx + gw, gy + gh); ctx.stroke();

    // Plot growing digital accumulator weight curve over M cycles
    ctx.strokeStyle = '#059669'; ctx.lineWidth = 2.6; ctx.beginPath();
    const limit = isReset ? M : mCur;
    for (let k = 0; k <= limit; k++) {
      const px = gx + (k / M) * gw;
      const prog = Math.pow(k / M, L);
      const py = gy + gh - prog * gh * 0.85;
      if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();

    if (isReset) {
      ctx.fillStyle = 'rgba(220, 38, 38, 0.14)';
      ctx.fillRect(gx, gy, gw, gh);
      ctx.fillStyle = '#dc2626'; ctx.font = '800 18px JetBrains Mono, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('RESET PULSE → LATCH FINAL DIGITAL SAMPLE & CLEAR INTEGRATORS', gx + gw / 2, gy + gh / 2);
      ctx.textAlign = 'left';
    }
    ctx.fillStyle = '#0f172a'; ctx.font = '700 12px JetBrains Mono, monospace';
    ctx.fillText(`Cycle: ${Math.min(mCur, M)} / ${M} (Scaled from M=${cfg.nyq.osr}) | Vin = ${vin.toFixed(2)} V | Decimator: ${st.decimFilter.toUpperCase()}`, gx, 312);
  }

  // ==================== 8. NOISE-SHAPING SAR ANIMATION ====================
  function renderNSSAR(W, H, cfg) {
    const isZh = currentLang === 'zh';
    const st = (cfg.structs && cfg.structs.nssar) || MultiADCEngine.getDefaultStruct('nssar');
    ctx.fillStyle = '#0f172a'; ctx.font = '700 13px Inter, sans-serif';
    ctx.fillText(
      isZh
        ? `Noise-Shaping SAR 残差整形与数字抽取动画 (${st.sarBits}-bit SAR • L=${st.nsOrder} 阶 ${st.nsFilter} • OSR=${cfg.nyq.osr})`
        : `Noise-Shaping SAR Residue Shaping & Digital Decimation (${st.sarBits}-bit SAR • L=${st.nsOrder} ${st.nsFilter} • OSR=${cfg.nyq.osr})`,
      16, 22
    );

    drawPanel(14, 36, 468, 306, isZh ? '1. SAR 粗量化输出 Y[n]（含残差反馈噪声整形）' : '1. Noise-Shaped SAR Output Y[n] (Residue Feedback Active)', '#1d4ed8');
    drawWave(26, 76, 444, 226, nsBuf.u, 'rgba(29, 78, 216, 0.35)', -1.2, 1.2, false, 2);
    drawWave(26, 76, 444, 226, nsBuf.y, '#dc2626', -1.2, 1.2, true, 1.9);

    drawPanel(498, 36, 468, 306, isZh ? '2. 数字后端低通抽取输出（噪声被推至高频后滤除）' : '2. Digital Decimation Backend Output (Shaped Noise Removed)', '#059669');
    drawWave(510, 76, 444, 226, nsBuf.u, 'rgba(29, 78, 216, 0.35)', -1.2, 1.2, false, 2);
    drawWave(510, 76, 444, 226, nsBuf.dec, '#059669', -1.2, 1.2, false, 2.5);
    ctx.fillStyle = '#059669'; ctx.font = '700 11px JetBrains Mono, monospace';
    ctx.fillText(`Loop Filter: ${st.nsFilter} (${st.nsOrder * 20} dB/dec) | CDAC DEM: ${st.cdacDem ? 'ON' : 'OFF'}`, 510, 326);
  }

  function drawFrame() {
    if (!canvas || !ctx || !currentCfg) return;
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#f8fbff';
    ctx.fillRect(0, 0, W, H);

    const type = currentCfg.adcType || 'sdm';
    if (type === 'sdm') renderSDM(W, H, currentCfg);
    else if (type === 'sar') renderSAR(W, H, currentCfg);
    else if (type === 'pipeline') renderPipeline(W, H, currentCfg);
    else if (type === 'flash') renderFlash(W, H, currentCfg);
    else if (type === 'twostep') renderTwoStep(W, H, currentCfg);
    else if (type === 'dualslope') renderDualSlope(W, H, currentCfg);
    else if (type === 'iadc') renderIADC(W, H, currentCfg);
    else renderNSSAR(W, H, currentCfg);
  }

  function advanceTick() {
    tick++;
    if (!currentCfg) return;
    if (currentCfg.adcType === 'sdm') stepSDM(currentCfg);
    else if (currentCfg.adcType === 'nssar') stepNSSAR(currentCfg);
  }

  function loop(ts) {
    if (!lastTs) lastTs = ts;
    const dt = Math.min(80, ts - lastTs);
    lastTs = ts;
    if (running) {
      accum += dt * speed;
      const stepMs = 36; // ~28 ticks/sec at 1x speed
      while (accum >= stepMs) {
        advanceTick();
        accum -= stepMs;
      }
    }
    drawFrame();
    rafId = requestAnimationFrame(loop);
  }

  function init(canvasId) {
    canvas = document.getElementById(canvasId);
    if (!canvas) return;
    ctx = canvas.getContext('2d');
    if (rafId) cancelAnimationFrame(rafId);
    lastTs = 0; accum = 0;
    rafId = requestAnimationFrame(loop);
  }

  function syncConfig(cfg, lang = 'en') {
    const typeChanged = !currentCfg || currentCfg.adcType !== cfg.adcType;
    currentCfg = cfg;
    currentLang = lang;
    if (typeChanged) {
      resetBuffers();
      // Pre-warm buffers so animation starts rich immediately
      for (let i = 0; i < 40; i++) advanceTick();
    }
    drawFrame();
  }

  function setRunning(on) { running = !!on; }
  function isRunning() { return running; }
  function stepOnce() { running = false; advanceTick(); drawFrame(); }
  function reset() { resetBuffers(); for (let i = 0; i < 12; i++) advanceTick(); drawFrame(); }
  function setSpeed(s) { speed = s; }
  function setControl(k, v) { ctrl[k] = v; drawFrame(); }

  return { init, syncConfig, setRunning, isRunning, stepOnce, reset, setSpeed, setControl };
})();
