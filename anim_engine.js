/**
 * Unified 4-Panel Interactive Multi-ADC & Digital Backend Animation Engine
 * Every single ADC architecture (all 8 Nyquist & Non-Nyquist types) shares ONE cohesive 4-panel layout:
 *   Panel 1 (Top-Left)     : 1. Analog Input Vin(t) & Front-End Waveform
 *   Panel 2 (Bottom-Left)  : 2. Core Internal Conversion Process (architecture-specific!)
 *   Panel 3 (Top-Right)    : 3. Digital Backend / DSP Collaboration Pipeline
 *   Panel 4 (Bottom-Right) : 4. Digital Output Waveform Dout[n] vs. Ideal Input Vin(t)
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

  const ctrl = {
    inputMode: 'sine',   // 'sine' | 'manual'
    manualVin: 0.37,     // -0.95 .. +0.95
    digFilter: 'sinc3',  // 'sinc3' | 'sinc4' | 'fir'
  };

  let currentCfg = null;
  let currentLang = 'en';

  // Unified streaming waveform ring buffers (used across ALL 8 ADCs so Input & Output waves always exist!)
  const BUF_LEN = 140;
  const buf = {
    u: [],        // Analog input Vin(t)
    aux: [],      // Architecture-specific front-end waveform (X1, Vdac, Vres, Vint, etc.)
    yRaw: [],     // Raw quantizer / bitstream output
    dOut: [],     // Digital backend output waveform Dout[n]
    marks: [],    // Strobe / reset / latch markers
    // SDM internal state
    intState: [0, 0, 0, 0, 0],
    prevY: 0,
    dwaPtr: 0,
    dwaActive: [],
    // NS-SAR internal state
    e1: 0, e2: 0, e3: 0,
    // Dual-slope & IADC & SAR cycle state
    cycle: 0,
    lastCode: 0,
    lastVin: 0,
    lastDout: 0,
    lastAux: 0,
    // SAR live trial state
    sarBits: [],
    sarTrail: [0],
    sarDac: 0,
    sarPhase: 0,
  };

  function resetBuffers() {
    tick = 0;
    buf.u = []; buf.aux = []; buf.yRaw = []; buf.dOut = []; buf.marks = [];
    buf.intState = [0, 0, 0, 0, 0]; buf.prevY = 0; buf.dwaPtr = 0; buf.dwaActive = [];
    buf.e1 = 0; buf.e2 = 0; buf.e3 = 0;
    buf.cycle = 0; buf.lastCode = 0; buf.lastVin = 0; buf.lastDout = 0; buf.lastAux = 0;
    buf.sarBits = []; buf.sarTrail = [0]; buf.sarDac = 0; buf.sarPhase = 0;
  }

  function pushSample(uVal, auxVal, yRawVal, dOutVal, mark = false) {
    buf.u.push(uVal);
    buf.aux.push(auxVal);
    buf.yRaw.push(yRawVal);
    buf.dOut.push(dOutVal);
    buf.marks.push(mark);
    buf.lastVin = uVal;
    buf.lastAux = auxVal;
    buf.lastDout = dOutVal;
    if (buf.u.length > BUF_LEN) {
      buf.u.shift(); buf.aux.shift(); buf.yRaw.shift(); buf.dOut.shift(); buf.marks.shift();
    }
  }

  function quantize(v, B) {
    const levels = Math.pow(2, Math.max(2, Math.min(16, B)));
    const lsb = 2.0 / levels;
    const clamped = Math.max(-1, Math.min(1 - lsb, v));
    const code = Math.max(0, Math.min(levels - 1, Math.floor((clamped + 1) / lsb)));
    return { code, val: -1 + (code + 0.5) * lsb, levels };
  }

  function getVin(n, freq = 0.018) {
    return ctrl.inputMode === 'manual' ? ctrl.manualVin : 0.68 * Math.sin(2 * Math.PI * freq * n);
  }

  function stepSimulation(cfg) {
    const type = cfg.adcType || 'sdm';
    const n = buf.cycle++;

    if (type === 'sdm') {
      const B = cfg.bits || 3;
      const nElem = Math.pow(2, B) - 1;
      const osrVis = Math.max(4, Math.min(20, Math.round((cfg.osr || 64) / 4)));
      const L = Math.max(1, Math.min(5, cfg.order || 3));
      const isBP = cfg.bandType === 'bp';
      const uVal = ctrl.inputMode === 'manual'
        ? ctrl.manualVin
        : (isBP ? 0.55 * Math.sin(2 * Math.PI * (0.25 + 0.012) * n) : 0.65 * Math.sin(2 * Math.PI * 0.014 * n));

      const err = uVal - buf.prevY;
      buf.intState[0] = Math.max(-1.5, Math.min(1.5, buf.intState[0] * 0.995 + 0.52 * err));
      for (let i = 1; i < L; i++) {
        buf.intState[i] = Math.max(-1.5, Math.min(1.5, buf.intState[i] * 0.995 + 0.42 * buf.intState[i - 1]));
      }
      const v = 0.85 * buf.intState[0] + (L >= 2 ? 0.45 * buf.intState[1] : 0) + (L >= 3 ? 0.25 * buf.intState[2] : 0);

      let yq = 0, code = 0;
      if (B === 1) { yq = v >= 0 ? 1 : -1; code = v >= 0 ? 1 : 0; }
      else {
        const step = 2 / nElem;
        code = Math.max(0, Math.min(nElem, Math.round((v + 1) / step)));
        yq = -1 + code * step;
      }
      buf.prevY = yq;
      buf.lastCode = code;

      // DWA pointer rotation
      const activeSet = [];
      if (B > 1) {
        if (cfg.dwa) {
          for (let k = 0; k < code; k++) activeSet.push((buf.dwaPtr + k) % nElem);
          buf.dwaPtr = (buf.dwaPtr + code) % nElem;
        } else {
          for (let k = 0; k < code; k++) activeSet.push(k);
        }
      } else if (code === 1) activeSet.push(0);
      buf.dwaActive = activeSet;

      // Digital Backend Sinc3 / Sinc4 / FIR decimation
      const winLen = ctrl.digFilter === 'sinc4' ? osrVis * 2 : (ctrl.digFilter === 'fir' ? Math.round(osrVis * 1.5) : osrVis);
      const tmpY = [...buf.yRaw, yq];
      let acc = 0, wSum = 0;
      const span = Math.min(tmpY.length, Math.max(4, winLen));
      for (let k = 0; k < span; k++) {
        const tn = (k + 0.5) / span;
        const w = ctrl.digFilter === 'sinc4'
          ? Math.pow(Math.sin(Math.PI * tn), 3)
          : (ctrl.digFilter === 'fir' ? 0.54 - 0.46 * Math.cos(2 * Math.PI * tn) : Math.sin(Math.PI * tn));
        acc += tmpY[tmpY.length - 1 - k] * w;
        wSum += w;
      }
      const decVal = wSum > 0 ? acc / wSum : yq;
      const isStrobe = (n % osrVis === 0);
      const outVal = (isStrobe || buf.dOut.length === 0) ? decVal : buf.dOut[buf.dOut.length - 1];
      pushSample(uVal, buf.intState[0], yq, outVal, isStrobe);

    } else if (type === 'sar') {
      const B = Math.max(4, Math.min(12, cfg.nyq.bits || 12));
      const uVal = getVin(n, 0.012);
      const cycleLen = B + 2;
      const ph = n % cycleLen;
      buf.sarPhase = ph;
      // Compute binary search on sampled Vin
      const heldVin = (ph === 0 || buf.u.length === 0) ? uVal : buf.lastVin;
      let dacV = 0;
      const trail = [0];
      const bits = [];
      for (let b = 0; b < B; b++) {
        if (b < ph) {
          const w = Math.pow(0.5, b + 1);
          const bit = heldVin >= dacV ? 1 : 0;
          bits.push(bit);
          dacV += bit ? w : -w;
          trail.push(dacV);
        } else bits.push(null);
      }
      buf.sarBits = bits;
      buf.sarTrail = trail;
      buf.sarDac = dacV;
      const q = quantize(uVal, Math.min(6, B)); // visible quantization steps at lower N
      const isLatch = (ph === B + 1);
      const prevOut = buf.dOut.length ? buf.dOut[buf.dOut.length - 1] : dacV;
      const outVal = isLatch ? quantize(heldVin, B).val : prevOut;
      if (isLatch) buf.lastCode = quantize(heldVin, B).code;
      pushSample(uVal, dacV, q.val, outVal, isLatch);

    } else if (type === 'flash') {
      const st = (cfg.structs && cfg.structs.flash) || MultiADCEngine.getDefaultStruct('flash');
      const B = Math.max(4, Math.min(8, cfg.nyq.bits || 6));
      const uVal = getVin(n, 0.022);
      const mis = ((cfg.nyq.misPct || 0.8) / 100) * 0.15 * (uVal * uVal - 0.5);
      const q = quantize(uVal + mis, B);
      buf.lastCode = q.code;
      // Aux shows folded waveform if folding > 1, else comparator ladder threshold
      const fold = st.folding || 1;
      const auxVal = fold > 1 ? Math.sin(fold * Math.PI * uVal) * 0.85 : q.val;
      pushSample(uVal, auxVal, q.val, q.val, true);

    } else if (type === 'pipeline') {
      const st = (cfg.structs && cfg.structs.pipeline) || MultiADCEngine.getDefaultStruct('pipeline');
      const effB = MultiADCEngine.getEffectiveBits('pipeline', { ...cfg.nyq, struct: st });
      const stg1B = (st.stages && st.stages[0]) || 1.5;
      const uVal = getVin(n, 0.018);
      // Stage-1 MDAC residue waveform
      const gain1 = Math.pow(2, Math.floor(stg1B));
      const subD = uVal > 0.25 ? 0.5 : (uVal < -0.25 ? -0.5 : 0);
      const vRes1 = Math.max(-1, Math.min(1, gain1 * uVal - gain1 * subD * 0.5));
      const q = quantize(uVal, effB);
      buf.lastCode = q.code;
      // Pipeline latency = stages.length cycles
      const lat = Math.min(buf.u.length, (st.stages || [1.5, 1.5, 1.5, 1.5]).length);
      const delayedIn = lat > 0 && buf.u.length >= lat ? buf.u[buf.u.length - lat] : uVal;
      const qOut = quantize(delayedIn, effB);
      pushSample(uVal, vRes1, vRes1, qOut.val, true);

    } else if (type === 'twostep') {
      const st = (cfg.structs && cfg.structs.twostep) || MultiADCEngine.getDefaultStruct('twostep');
      const n1 = st.coarseBits || 5, n2 = st.fineBits || 6, ov = st.overlap || 1;
      const effB = Math.max(4, n1 + n2 - ov);
      const uVal = getVin(n, 0.018);
      const qc = quantize(uVal, n1);
      const vRes = Math.max(-1, Math.min(1, (uVal - qc.val) * Math.pow(2, Math.max(1, n1 - ov))));
      const qFull = quantize(uVal, effB);
      buf.lastCode = qFull.code;
      pushSample(uVal, vRes, qc.val, qFull.val, (n % 2 === 0));

    } else if (type === 'dualslope') {
      const B = cfg.nyq.bits || 14;
      const uVal = Math.abs(getVin(n, 0.008)); // positive unipolar magnitude for clear ramp
      const period = 36;
      const ph = n % period;
      const t1 = 18;
      const heldU = (ph === 0 || buf.u.length === 0) ? uVal : Math.abs(buf.lastVin);
      const t2Dur = Math.max(3, Math.round(16 * heldU));
      let vInt = 0;
      if (ph <= t1) vInt = (ph / t1) * heldU;
      else if (ph <= t1 + t2Dur) vInt = heldU * (1 - (ph - t1) / t2Dur);
      else vInt = 0;
      const isLatch = (ph === t1 + t2Dur);
      const prevOut = buf.dOut.length ? buf.dOut[buf.dOut.length - 1] : heldU;
      const q = quantize(heldU, B);
      if (isLatch) buf.lastCode = q.code;
      pushSample(uVal, vInt * 1.15 - 0.55, vInt, isLatch ? q.val : prevOut, isLatch);

    } else if (type === 'iadc') {
      const st = (cfg.structs && cfg.structs.iadc) || MultiADCEngine.getDefaultStruct('iadc');
      const L = st.iadcOrder || 2;
      const qB = st.iadcBits || 1;
      const M = 24; // visual reset period
      const ph = n % M;
      const uVal = getVin(n, 0.01);
      const isReset = (ph === M - 1);
      const ramp = Math.pow((ph + 1) / M, L) * uVal;
      const q = quantize(uVal, Math.min(14, qB + L * 3));
      const prevOut = buf.dOut.length ? buf.dOut[buf.dOut.length - 1] : q.val;
      if (isReset) buf.lastCode = q.code;
      pushSample(uVal, ramp, quantize(uVal, qB).val, isReset ? q.val : prevOut, isReset);

    } else {
      // NS-SAR
      const st = (cfg.structs && cfg.structs.nssar) || MultiADCEngine.getDefaultStruct('nssar');
      const B = st.sarBits || 10;
      const ord = st.nsOrder || 2;
      const osrVis = Math.max(4, Math.min(16, Math.round((cfg.nyq.osr || 16) / 2)));
      const uVal = getVin(n, 0.018);
      const fb = ord === 1 ? 0.85 * buf.e1 : (ord === 2 ? 1.5 * buf.e1 - 0.65 * buf.e2 : 1.9 * buf.e1 - 1.3 * buf.e2 + 0.32 * buf.e3);
      const q = quantize(uVal + fb, Math.min(5, B)); // visual SAR quantization step
      buf.e3 = buf.e2; buf.e2 = buf.e1; buf.e1 = q.val - (uVal + fb);
      buf.lastCode = q.code;
      const tmp = [...buf.yRaw, q.val];
      const span = Math.min(tmp.length, osrVis);
      let s = 0;
      for (let k = 0; k < span; k++) s += tmp[tmp.length - 1 - k];
      pushSample(uVal, fb, q.val, s / span, (n % osrVis === 0));
    }
  }

  // ==================== UNIFIED DRAWING PRIMITIVES ====================
  function drawPanel(x, y, w, h, title, accent = '#1d4ed8') {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.roundRect(x, y, w, h, 8); ctx.fill(); ctx.stroke();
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
    let prevY = y + h / 2;
    for (let i = 0; i < arr.length; i++) {
      const px = x + (i / (arr.length - 1)) * w;
      const norm = (Math.max(minV, Math.min(maxV, arr[i])) - minV) / (maxV - minV);
      const py = y + h * (1 - norm);
      if (i === 0) ctx.moveTo(px, py);
      else if (stepMode) { ctx.lineTo(px, prevY); ctx.lineTo(px, py); }
      else ctx.lineTo(px, py);
      prevY = py;
    }
    ctx.stroke();
  }

  function drawDigitalPipeline(blocks, statusLine) {
    const startX = 532;
    const totalW = 420;
    const gap = 12;
    const bw = Math.floor((totalW - gap * (blocks.length - 1)) / blocks.length);
    const activeIdx = Math.floor(tick / 7) % blocks.length;

    blocks.forEach((b, idx) => {
      const bx = startX + idx * (bw + gap);
      const lit = (activeIdx === idx);
      ctx.fillStyle = b.fc || '#f8fafc';
      ctx.strokeStyle = lit ? '#f59e0b' : (b.ec || '#1d4ed8');
      ctx.lineWidth = lit ? 2.8 : 1.7;
      ctx.beginPath(); ctx.roundRect(bx, 74, bw, 62, 7); ctx.fill(); ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillStyle = b.tc || '#0f172a';
      ctx.font = '700 10.5px Inter, sans-serif';
      ctx.fillText(b.t1, bx + bw / 2, 100);
      ctx.fillStyle = b.tc ? '#dbeafe' : (b.ec || '#1d4ed8');
      ctx.font = '600 9px JetBrains Mono, monospace';
      ctx.fillText(b.t2, bx + bw / 2, 118);
      ctx.textAlign = 'left';

      if (idx < blocks.length - 1) {
        ctx.strokeStyle = '#64748b'; ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.moveTo(bx + bw, 105); ctx.lineTo(bx + bw + gap - 2, 105); ctx.stroke();
      }
    });

    ctx.fillStyle = '#059669';
    ctx.font = '700 10px JetBrains Mono, monospace';
    ctx.fillText(statusLine, startX, 162);
  }

  function drawBridgeArrow() {
    const pulseX = 486 + ((tick * 2) % 24);
    ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(484, 196); ctx.lineTo(516, 196); ctx.stroke();
    ctx.fillStyle = '#1d4ed8';
    ctx.beginPath(); ctx.arc(pulseX, 196, 4, 0, Math.PI * 2); ctx.fill();
  }

  // ==================== UNIFIED 4-PANEL RENDERER ====================
  function drawFrame() {
    if (!canvas || !ctx || !currentCfg) return;
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#f8fbff';
    ctx.fillRect(0, 0, W, H);

    const cfg = currentCfg;
    const type = cfg.adcType || 'sdm';
    const isZh = currentLang === 'zh';

    // Architecture metadata for unified 4 panels
    let headerTitle = '';
    let p1Title = '', p1Leg1 = '— Vin(t)', p1Leg2 = '', p1AuxStep = false;
    let p2Title = '';
    let p3Title = '', p3Blocks = [], p3Status = '';
    let p4Title = '', p4Sub = '';

    if (type === 'sdm') {
      const B = cfg.bits || 3, L = cfg.order || 3;
      const hasCT = cfg.stages && cfg.stages.some((s) => s.type === 'ct');
      const domStr = cfg.stages ? cfg.stages.map((s) => s.type.toUpperCase()).join('+') : cfg.domain.toUpperCase();
      const fLbl = ctrl.digFilter === 'sinc4' ? 'Sinc⁴' : (ctrl.digFilter === 'fir' ? 'Halfband FIR' : 'Sinc³');
      headerTitle = isZh
        ? `ΣΔ ADC 统一动画 (L=${L}, ${domStr}, ${B}-bit, OSR=${cfg.osr}) — 输入 → 调制/DWA → 数字抽取 → 重建输出`
        : `ΣΔ ADC (L=${L}, ${domStr}, ${B}-bit, OSR=${cfg.osr}) — Input → Modulator/DWA → Digital DSP → Output`;
      p1Title = isZh ? `1. 输入波形 Vin(t) 与第 1 级 ${hasCT ? 'CT 连续' : 'DT 开关电容'} 积分状态` : `1. Input Vin(t) & Stage-1 (${hasCT ? 'CT Ramp' : 'DT Step'}) State`;
      p1Leg2 = `— Int1 X1 (${hasCT ? 'CT' : 'DT'})`;
      p1AuxStep = !hasCT;
      p2Title = isZh ? `2. 核心过程：${B}-bit 高速码流 Y[n] 与 ${cfg.dwa && B > 1 ? '1阶 DWA 旋转指针' : '静态 DAC'}` : `2. Core Process: ${B}-bit Bitstream Y[n] + ${cfg.dwa && B > 1 ? '1st-Order DWA Pointer' : 'Static DAC'}`;
      p3Title = isZh ? `3. 数字后端协作：${fLbl} 抽取滤波器 + ↓OSR 降采样` : `3. Digital Backend: ${fLbl} Decimation Filter + ↓OSR`;
      p3Blocks = [
        { t1: 'Y[n] @ Fs', t2: `${B}-bit Stream`, fc: '#fef2f2', ec: '#dc2626' },
        { t1: fLbl, t2: 'Lowpass LPF', fc: '#ecfdf5', ec: '#059669' },
        { t1: `↓ ${cfg.osr}`, t2: 'Downsample', fc: '#eff6ff', ec: '#1d4ed8' },
        { t1: 'Dout[k]', t2: 'High ENOB', fc: '#1d4ed8', ec: '#1e40af', tc: '#fff' },
      ];
      const strobe = buf.marks[buf.marks.length - 1];
      p3Status = `Clk #${buf.cycle} | Decimation Strobe: ${strobe ? '● LATCHED SAMPLE' : '○ Filtering Out-of-Band Noise...'}`;
      p4Title = isZh ? '4. 数字输出波形 Dout[k]（量化噪声已被数字后端滤除）' : '4. Reconstructed Digital Output Dout[k] vs. Input Vin(t)';
      p4Sub = `Vin=${buf.lastVin.toFixed(2)}V | Dout=${buf.lastDout.toFixed(2)}V | Filter=${fLbl}`;

    } else if (type === 'sar') {
      const st = (cfg.structs && cfg.structs.sar) || MultiADCEngine.getDefaultStruct('sar');
      const B = Math.max(4, Math.min(12, cfg.nyq.bits || 12));
      headerTitle = isZh
        ? `SAR ADC 统一动画 (${B}-bit, ${st.dacTopo.toUpperCase()}, ${st.switchScheme}, +${st.redundancy}b 冗余) — 输入 → 二分搜索 → 数字逻辑 → 输出`
        : `SAR ADC (${B}-bit, ${st.dacTopo.toUpperCase()}, ${st.switchScheme}, +${st.redundancy}b Red.) — Input → Binary Search → SAR Logic → Output`;
      p1Title = isZh ? '1. 输入波形 Vin(t) 与 CDAC 逼近电压 Vdac(t)' : '1. Input Waveform Vin(t) & CDAC Approximation Vdac(t)';
      p1Leg2 = '— Vdac(t) Search';
      p1AuxStep = true;
      p2Title = isZh ? `2. 核心过程：${st.dacTopo.toUpperCase()} CDAC 电容切换与逐位 SAR 寄存器` : `2. Core Process: ${st.dacTopo.toUpperCase()} CDAC Switches & SAR Register`;
      p3Title = isZh ? '3. 数字后端协作：比较器判决 → SAR 状态机 → 冗余校准' : '3. Digital Backend: Comparator → SAR FSM → Redundancy Cal.';
      p3Blocks = [
        { t1: 'CMP Out', t2: '1-bit/Clk', fc: '#fffbeb', ec: '#d97706' },
        { t1: 'SAR FSM', t2: `${B} Trials`, fc: '#eff6ff', ec: '#1d4ed8' },
        { t1: st.redundancy > 0 ? `+${st.redundancy}b Cal` : 'Binary Wt', t2: st.redundancy > 0 ? 'Sub-Radix' : 'Direct', fc: '#ecfdf5', ec: '#059669' },
        { t1: 'Dout[n]', t2: `${B}-bit Code`, fc: '#1d4ed8', ec: '#1e40af', tc: '#fff' },
      ];
      p3Status = `Trial Phase: ${buf.sarPhase}/${B} | Code = ${buf.lastCode} | Err = ${((buf.lastVin - buf.sarDac) * 1000).toFixed(1)} mV`;
      p4Title = isZh ? '4. 数字输出波形 Dout[n]（逐次逼近锁存输出对比）' : '4. Latched Digital Output Waveform Dout[n] vs. Input Vin(t)';
      p4Sub = `Vin=${buf.lastVin.toFixed(2)}V | Dout=${buf.lastDout.toFixed(2)}V | ${B}-bit SAR`;

    } else if (type === 'flash') {
      const st = (cfg.structs && cfg.structs.flash) || MultiADCEngine.getDefaultStruct('flash');
      const B = Math.max(4, Math.min(8, cfg.nyq.bits || 6));
      headerTitle = isZh
        ? `Flash ADC 统一动画 (${B}-bit, ${st.folding}× Folding, ${st.interp}× Interp, ${st.encoder.toUpperCase()}) — 输入 → 并行比较 → 编码 → 输出`
        : `Flash ADC (${B}-bit, ${st.folding}× Fold, ${st.interp}× Interp, ${st.encoder.toUpperCase()}) — Input → Parallel Comp → Encoder → Output`;
      p1Title = isZh ? `1. 输入波形 Vin(t) 与 ${st.folding > 1 ? `${st.folding}× 折叠波形` : '单周期并行量化阶梯'}` : `1. Input Vin(t) & ${st.folding > 1 ? `${st.folding}× Folded Signal` : '1-Cycle Quantized Level'}`;
      p1Leg2 = st.folding > 1 ? `— ${st.folding}× Folded` : '— Quantized';
      p1AuxStep = st.folding === 1;
      p2Title = isZh ? `2. 核心过程：并行比较器阵列（${Math.pow(2, B) - 1} 路单周期同时判决）` : `2. Core Process: Parallel Comparator Ladder (${Math.pow(2, B) - 1} Comp. in 1 Clk)`;
      p3Title = isZh ? `3. 数字后端协作：温度计码 → ${st.encoder.toUpperCase()} 气泡纠错编码` : `3. Digital Backend: Thermometer → ${st.encoder.toUpperCase()} Bubble-Free Encoder`;
      p3Blocks = [
        { t1: 'Latches', t2: `${Math.pow(2, B) - 1} Taps`, fc: '#fffbeb', ec: '#d97706' },
        { t1: 'Therm Code', t2: '111..000', fc: '#ecfdf5', ec: '#059669' },
        { t1: st.encoder.toUpperCase(), t2: 'Bubble Corr', fc: '#eff6ff', ec: '#1d4ed8' },
        { t1: 'Dout[n]', t2: `${B}-bit @ Fs`, fc: '#1d4ed8', ec: '#1e40af', tc: '#fff' },
      ];
      p3Status = `1-Cycle Latency | Code = ${buf.lastCode.toString(2).padStart(B, '0')} (Dec ${buf.lastCode})`;
      p4Title = isZh ? '4. 数字输出波形 Dout[n]（零流水延迟单周期输出）' : '4. Single-Cycle Digital Output Waveform Dout[n] vs. Input Vin(t)';
      p4Sub = `Vin=${buf.lastVin.toFixed(2)}V | Dout=${buf.lastDout.toFixed(2)}V | ${B}-bit Flash`;

    } else if (type === 'pipeline') {
      const st = (cfg.structs && cfg.structs.pipeline) || MultiADCEngine.getDefaultStruct('pipeline');
      const effB = MultiADCEngine.getEffectiveBits('pipeline', { ...cfg.nyq, struct: st });
      const nSt = (st.stages || []).length;
      headerTitle = isZh
        ? `Pipeline ADC 统一动画 (${nSt} 级 + ${st.backendBits}b Backend = ${effB}-bit) — 输入/残差 → 并发流水 → 数字对齐 → 输出`
        : `Pipeline ADC (${nSt} Stages + ${st.backendBits}b Backend = ${effB}-bit) — Input/Residue → Concurrent Stages → Delay Align → Output`;
      p1Title = isZh ? '1. 输入波形 Vin(t) 与第 1 级 MDAC 放大残差 Vres1(t)' : '1. Input Waveform Vin(t) & Stage-1 MDAC Amplified Residue Vres1(t)';
      p1Leg2 = '— Stage-1 Vres1';
      p2Title = isZh ? `2. 核心过程：${nSt} 级 MDAC 并发流水线（每周期吞吐 1 个新采样点）` : `2. Core Process: ${nSt}-Stage Concurrent MDAC Pipeline (1 Sample/Clk)`;
      p3Title = isZh ? `3. 数字后端协作：移位寄存器延时对齐 + 冗余纠错 (${st.digCorr ? 'ON' : 'OFF'})` : `3. Digital Backend: Shift-Reg Delay Alignment + Redundancy (${st.digCorr ? 'ON' : 'OFF'})`;
      p3Blocks = [
        { t1: 'Stage Bits', t2: `${nSt}× MDAC`, fc: '#ecfdf5', ec: '#059669' },
        { t1: 'Shift Reg', t2: `z⁻${nSt}..z⁻¹`, fc: '#eff6ff', ec: '#1d4ed8' },
        { t1: st.digCorr ? 'Red. Add' : 'Direct', t2: st.digCorr ? 'Offset Corr' : 'Raw Bits', fc: '#fffbeb', ec: '#d97706' },
        { t1: 'Dout[n]', t2: `${effB}-bit Out`, fc: '#1d4ed8', ec: '#1e40af', tc: '#fff' },
      ];
      p3Status = `Latency = ${nSt} Clks | Throughput = 1 Sample/Clk | Code = ${buf.lastCode}`;
      p4Title = isZh ? `4. 数字输出波形 Dout[n]（含 ${nSt} 周期流水延时对齐输出）` : `4. Time-Aligned Digital Output Dout[n] (${nSt}-Clk Pipeline Latency)`;
      p4Sub = `Vin=${buf.lastVin.toFixed(2)}V | Dout=${buf.lastDout.toFixed(2)}V | ${effB}-bit Pipeline`;

    } else if (type === 'twostep') {
      const st = (cfg.structs && cfg.structs.twostep) || MultiADCEngine.getDefaultStruct('twostep');
      const n1 = st.coarseBits || 5, n2 = st.fineBits || 6, ov = st.overlap || 1;
      const effB = Math.max(4, n1 + n2 - ov);
      headerTitle = isZh
        ? `Two-Step ADC 统一动画 (${n1}b Coarse + ${n2}b ${st.fineArch.toUpperCase()} Fine − ${ov}b Overlap = ${effB}-bit)`
        : `Two-Step ADC (${n1}b Coarse + ${n2}b ${st.fineArch.toUpperCase()} Fine − ${ov}b Overlap = ${effB}-bit)`;
      p1Title = isZh ? `1. 输入波形 Vin(t) 与放大残差波形 Vres(t) (×2^${Math.max(1, n1 - ov)})` : `1. Input Vin(t) & Amplified Residue Vres(t) (Gain 2^${Math.max(1, n1 - ov)})`;
      p1Leg2 = '— Amplified Vres';
      p2Title = isZh ? `2. 核心过程：粗量化 (${n1}b) → Sub-DAC 减法放大 → 细量化 (${n2}b ${st.fineArch.toUpperCase()})` : `2. Core Process: Coarse (${n1}b) → Sub-DAC Subtract & Amp → Fine (${n2}b ${st.fineArch.toUpperCase()})`;
      p3Title = isZh ? `3. 数字后端协作：MSB + LSB ${ov}-bit 重叠纠错合并器` : `3. Digital Backend: MSB + LSB ${ov}-bit Overlap Error Combiner`;
      p3Blocks = [
        { t1: `MSB (${n1}b)`, t2: 'Coarse', fc: '#eff6ff', ec: '#1d4ed8' },
        { t1: `LSB (${n2}b)`, t2: st.fineArch.toUpperCase(), fc: '#ecfdf5', ec: '#059669' },
        { t1: `−${ov}b Ov.`, t2: 'Offset Corr', fc: '#fffbeb', ec: '#d97706' },
        { t1: 'Dout[n]', t2: `${effB}-bit Out`, fc: '#1d4ed8', ec: '#1e40af', tc: '#fff' },
      ];
      p3Status = `Active Phase: ${['Coarse Flash', 'Sub-DAC & Amp', `Fine ${st.fineArch.toUpperCase()}`, 'Overlap Combine'][Math.floor(tick / 14) % 4]} | Code = ${buf.lastCode}`;
      p4Title = isZh ? '4. 数字输出波形 Dout[n]（粗细合并高精度输出对比）' : '4. Combined Digital Output Waveform Dout[n] vs. Input Vin(t)';
      p4Sub = `Vin=${buf.lastVin.toFixed(2)}V | Dout=${buf.lastDout.toFixed(2)}V | ${effB}-bit Two-Step`;

    } else if (type === 'dualslope') {
      const st = (cfg.structs && cfg.structs.dualslope) || MultiADCEngine.getDefaultStruct('dualslope');
      const B = cfg.nyq.bits || 14;
      headerTitle = isZh
        ? `${st.slopeMode.toUpperCase()} 积分型 ADC 统一动画 (${B}-bit, 工频陷波 ${st.mainsRej}) — 输入/斜坡 → 积分计时 → 计数器 → 输出`
        : `${st.slopeMode.toUpperCase()} Integrating ADC (${B}-bit, ${st.mainsRej} Notch) — Input/Ramp → T1/T2 → Counter → Output`;
      p1Title = isZh ? '1. 输入电平 |Vin(t)| 与积分器三角斜坡波形 Vint(t)' : '1. Input |Vin(t)| & Integrator Triangular Ramp Vint(t)';
      p1Leg2 = '— Integrator Vint';
      p2Title = isZh ? `2. 核心过程：T1 固定正积分 Vin → T2 恒流反积分 −Vref → 过零判决` : `2. Core Process: T1 Integrate Vin → T2 De-Integrate −Vref → 0V Cross`;
      p3Title = isZh ? '3. 数字后端协作：过零触发 → N-bit 计数器 → T2/T1 归一化' : '3. Digital Backend: 0V Trigger → N-bit Counter → T2/T1 Ratio';
      p3Blocks = [
        { t1: '0V Comp', t2: 'Stop Pulse', fc: '#fffbeb', ec: '#d97706' },
        { t1: 'Counter', t2: `Count T2`, fc: '#eff6ff', ec: '#1d4ed8' },
        { t1: 'T2 / T1', t2: 'RC Cancels', fc: '#ecfdf5', ec: '#059669' },
        { t1: 'Dout[n]', t2: `${B}-bit Out`, fc: '#1d4ed8', ec: '#1e40af', tc: '#fff' },
      ];
      p3Status = `Auto-Zero: ${st.autoZero ? 'ON' : 'OFF'} | Mains Notch: ${st.mainsRej} | Latched Code = ${buf.lastCode}`;
      p4Title = isZh ? '4. 数字输出波形 Dout[n]（每周期过零锁存高精度输出）' : '4. Zero-Crossing Latched Output Dout[n] vs. Input |Vin(t)|';
      p4Sub = `|Vin|=${buf.lastVin.toFixed(2)}V | Dout=${buf.lastDout.toFixed(2)}V | ${B}-bit ${st.slopeMode}`;

    } else if (type === 'iadc') {
      const st = (cfg.structs && cfg.structs.iadc) || MultiADCEngine.getDefaultStruct('iadc');
      const L = st.iadcOrder || 2, qB = st.iadcBits || 1;
      headerTitle = isZh
        ? `Incremental ΣΔ (IADC) 统一动画 (L=${L}, ${st.iadcDomain.toUpperCase()}, ${qB}-bit, M=${cfg.nyq.osr}) — 输入 → 周期复位 → CoI 累加 → 输出`
        : `Incremental ΣΔ (IADC) (L=${L}, ${st.iadcDomain.toUpperCase()}, ${qB}-bit, M=${cfg.nyq.osr}) — Input → Periodic Reset → CoI → Output`;
      p1Title = isZh ? `1. 输入波形 Vin(t) 与可复位 ${L} 阶积分器包络（每 M 周期清零）` : `1. Input Vin(t) & Resettable L=${L} Integrator Envelope (Resets Every M)`;
      p1Leg2 = '— Resettable Int';
      p2Title = isZh ? `2. 核心过程：${qB}-bit 量化码流 + 周期同步复位脉冲（零延迟 MUX）` : `2. Core Process: ${qB}-bit Bitstream + Periodic Reset Pulse (Zero-Latency MUX)`;
      p3Title = isZh ? `3. 数字后端协作：${st.decimFilter.toUpperCase()} 加权累加器 + M 周期锁存复位` : `3. Digital Backend: ${st.decimFilter.toUpperCase()} Weighted Accumulator + M-Reset Latch`;
      p3Blocks = [
        { t1: 'Y[n]', t2: `${qB}-bit Stream`, fc: '#fef2f2', ec: '#dc2626' },
        { t1: st.decimFilter.toUpperCase(), t2: `Order L=${L}`, fc: '#ecfdf5', ec: '#059669' },
        { t1: 'Reset', t2: `Every M=${cfg.nyq.osr}`, fc: '#fffbeb', ec: '#d97706' },
        { t1: 'Dout[k]', t2: 'Zero Latency', fc: '#1d4ed8', ec: '#1e40af', tc: '#fff' },
      ];
      const isRst = buf.marks[buf.marks.length - 1];
      p3Status = `Cycle ${buf.cycle % 24}/24 (Scaled M=${cfg.nyq.osr}) | ${isRst ? '● RESET & LATCHED!' : '○ Integrating...'}`;
      p4Title = isZh ? '4. 数字输出波形 Dout[k]（每帧复位锁存单次精密采样）' : '4. Frame-Latched Digital Output Dout[k] vs. Input Vin(t)';
      p4Sub = `Vin=${buf.lastVin.toFixed(2)}V | Dout=${buf.lastDout.toFixed(2)}V | L=${L} IADC`;

    } else {
      // NS-SAR
      const st = (cfg.structs && cfg.structs.nssar) || MultiADCEngine.getDefaultStruct('nssar');
      const B = st.sarBits || 10, ord = st.nsOrder || 2;
      headerTitle = isZh
        ? `Noise-Shaping SAR 统一动画 (${B}-bit SAR, L=${ord} 阶 ${st.nsFilter}, OSR=${cfg.nyq.osr}) — 输入 → SAR+残差整形 → 抽取 → 输出`
        : `Noise-Shaping SAR (${B}-bit SAR, L=${ord} ${st.nsFilter}, OSR=${cfg.nyq.osr}) — Input → SAR+Residue Shaping → Decim → Output`;
      p1Title = isZh ? `1. 输入波形 Vin(t) 与 ${ord} 阶环路滤波反馈残差` : `1. Input Vin(t) & ${ord}-Order Loop-Filter Feedback Residue`;
      p1Leg2 = `— L=${ord} Residue FB`;
      p2Title = isZh ? `2. 核心过程：SAR 粗量化 + ${st.nsFilter} 残差反馈 (${ord * 20} dB/dec)` : `2. Core Process: SAR Core + ${st.nsFilter} Residue Feedback (${ord * 20} dB/dec)`;
      p3Title = isZh ? `3. 数字后端协作：低通抽取滤波器 ↓${cfg.nyq.osr} + CDAC DEM (${st.cdacDem ? 'ON' : 'OFF'})` : `3. Digital Backend: Decimation Filter ↓${cfg.nyq.osr} + CDAC DEM (${st.cdacDem ? 'ON' : 'OFF'})`;
      p3Blocks = [
        { t1: `${B}b SAR`, t2: 'Low Power', fc: '#eff6ff', ec: '#1d4ed8' },
        { t1: st.nsFilter, t2: `L=${ord} NTF`, fc: '#ecfdf5', ec: '#059669' },
        { t1: `↓ ${cfg.nyq.osr}`, t2: 'Decimate', fc: '#fffbeb', ec: '#d97706' },
        { t1: 'Dout[k]', t2: 'High FoM', fc: '#1d4ed8', ec: '#1e40af', tc: '#fff' },
      ];
      p3Status = `NTF Slope: ${ord * 20} dB/dec | CDAC DEM: ${st.cdacDem ? 'ACTIVE' : 'OFF'} | OSR = ${cfg.nyq.osr}`;
      p4Title = isZh ? '4. 数字输出波形 Dout[k]（经抽取滤除整形后量化噪声）' : '4. Decimated Digital Output Dout[k] vs. Input Vin(t)';
      p4Sub = `Vin=${buf.lastVin.toFixed(2)}V | Dout=${buf.lastDout.toFixed(2)}V | NS-SAR`;
    }

    // ---- TOP HEADER ----
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 12.5px Inter, sans-serif';
    ctx.fillText(headerTitle, 16, 22);

    // ---- PANEL 1 (TOP-LEFT): UNIFIED INPUT + FRONT-END WAVEFORM ----
    drawPanel(14, 34, 468, 152, p1Title, '#1d4ed8');
    ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(24, 126); ctx.lineTo(472, 126); ctx.stroke();
    drawWave(24, 74, 448, 102, buf.u, '#1d4ed8', -1.2, 1.2, false, 2.2);
    drawWave(24, 74, 448, 102, buf.aux, '#d97706', -1.3, 1.3, p1AuxStep, 1.7);
    ctx.font = '600 10px JetBrains Mono, monospace';
    ctx.fillStyle = '#1d4ed8'; ctx.fillText(p1Leg1, 26, 68);
    ctx.fillStyle = '#d97706'; ctx.fillText(p1Leg2, 106, 68);

    // ---- PANEL 2 (BOTTOM-LEFT): ARCHITECTURE-SPECIFIC CORE PROCESS ----
    drawPanel(14, 196, 468, 170, p2Title, '#dc2626');
    drawCoreProcessPanel(type, cfg);

    // ---- ANIMATED DATA-FLOW BRIDGE ARROW ----
    drawBridgeArrow();

    // ---- PANEL 3 (TOP-RIGHT): UNIFIED DIGITAL BACKEND PIPELINE ----
    drawPanel(518, 34, 448, 152, p3Title, '#059669');
    drawDigitalPipeline(p3Blocks, p3Status);

    // ---- PANEL 4 (BOTTOM-RIGHT): UNIFIED DIGITAL OUTPUT WAVEFORM VS INPUT ----
    drawPanel(518, 196, 448, 170, p4Title, '#059669');
    ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(528, 294); ctx.lineTo(956, 294); ctx.stroke();
    // Draw strobe / latch vertical guide ticks
    for (let i = 0; i < buf.marks.length; i++) {
      if (buf.marks[i] && (type === 'sdm' || type === 'sar' || type === 'dualslope' || type === 'iadc' || type === 'nssar')) {
        const px = 528 + (i / Math.max(1, buf.marks.length - 1)) * 428;
        ctx.strokeStyle = type === 'iadc' ? 'rgba(220, 38, 38, 0.28)' : 'rgba(5, 150, 105, 0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(px, 238); ctx.lineTo(px, 346); ctx.stroke();
      }
    }
    drawWave(528, 238, 428, 108, buf.u, 'rgba(29, 78, 216, 0.35)', -1.2, 1.2, false, 2);
    drawWave(528, 238, 428, 108, buf.dOut, '#059669', -1.2, 1.2, true, 2.4);
    ctx.font = '600 10px JetBrains Mono, monospace';
    ctx.fillStyle = 'rgba(29, 78, 216, 0.78)'; ctx.fillText('— Ideal Vin', 532, 232);
    ctx.fillStyle = '#059669'; ctx.fillText('— Dout[n]', 616, 232);
    ctx.fillStyle = '#475569'; ctx.fillText(p4Sub, 532, 358);
  }

  // ==================== PANEL 2: ARCHITECTURE-SPECIFIC CORE PROCESS ====================
  function drawCoreProcessPanel(type, cfg) {
    if (type === 'sdm') {
      const B = cfg.bits || 3, nElem = Math.pow(2, B) - 1;
      drawWave(24, 226, 448, 72, buf.yRaw, '#dc2626', -1.2, 1.2, true, 1.8);
      const maxDraw = Math.min(nElem, 31);
      const barW = Math.min(26, Math.floor(420 / Math.max(1, maxDraw)) - 3);
      ctx.fillStyle = '#475569'; ctx.font = '600 10px JetBrains Mono, monospace';
      ctx.fillText(`DAC Units (${nElem}) • DWA Ptr = ${buf.dwaPtr} • ${cfg.dwa && B > 1 ? 'ROTATING' : 'STATIC'}`, 26, 316);
      for (let i = 0; i < maxDraw; i++) {
        const on = buf.dwaActive.includes(i);
        const isPtr = (i === buf.dwaPtr && cfg.dwa && B > 1);
        ctx.fillStyle = on ? '#dc2626' : '#f1f5f9';
        ctx.strokeStyle = isPtr ? '#1d4ed8' : '#cbd5e1';
        ctx.lineWidth = isPtr ? 2.2 : 1;
        ctx.beginPath(); ctx.roundRect(26 + i * (barW + 3), 324, barW, 28, 4); ctx.fill(); ctx.stroke();
        if (barW >= 15) {
          ctx.fillStyle = on ? '#fff' : '#64748b';
          ctx.font = '700 9px JetBrains Mono, monospace';
          ctx.fillText(String(i), 26 + i * (barW + 3) + 4, 342);
        }
      }
    } else if (type === 'sar') {
      const B = Math.max(4, Math.min(12, cfg.nyq.bits || 12));
      const nShow = Math.min(B, 10);
      const cw = Math.floor(428 / nShow) - 4;
      for (let i = 0; i < nShow; i++) {
        const bx = 26 + i * (cw + 4);
        const bVal = buf.sarBits[i];
        const active = (buf.sarPhase - 1 === i);
        ctx.fillStyle = bVal === 1 ? '#1d4ed8' : (bVal === 0 ? '#fef2f2' : '#f8fafc');
        ctx.strokeStyle = active ? '#f59e0b' : (bVal === 1 ? '#1e40af' : '#cbd5e1');
        ctx.lineWidth = active ? 2.5 : 1.2;
        ctx.beginPath(); ctx.roundRect(bx, 242, cw, 54, 5); ctx.fill(); ctx.stroke();
        ctx.textAlign = 'center';
        ctx.fillStyle = bVal === 1 ? '#fff' : '#0f172a';
        ctx.font = '700 12px JetBrains Mono, monospace';
        ctx.fillText(bVal === null || bVal === undefined ? '?' : String(bVal), bx + cw / 2, 274);
        ctx.fillStyle = '#64748b'; ctx.font = '9px JetBrains Mono, monospace';
        ctx.fillText(`b${B - 1 - i}`, bx + cw / 2, 236);
        ctx.fillText(bVal === 1 ? 'V+' : (bVal === 0 ? 'V−' : 'cm'), bx + cw / 2, 310);
        ctx.textAlign = 'left';
      }
      ctx.fillStyle = '#0f172a'; ctx.font = '700 11px JetBrains Mono, monospace';
      ctx.fillText(`SAR Register: ${buf.sarBits.map((b) => (b === null || b === undefined ? '_' : b)).join('')}  |  Vdac = ${buf.sarDac.toFixed(3)} V`, 26, 344);

    } else if (type === 'flash') {
      const norm = (buf.lastVin + 1) / 2;
      const nVis = 14;
      const colW = Math.floor(432 / nVis) - 3;
      let therm = '';
      for (let i = 0; i < nVis; i++) {
        const thresh = (i + 1) / (nVis + 1);
        const high = norm >= thresh;
        therm += high ? '1' : '0';
        const bx = 26 + i * (colW + 3);
        const bh = 24 + i * 4.5;
        ctx.fillStyle = high ? '#059669' : '#e2e8f0';
        ctx.strokeStyle = high ? '#047857' : '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.roundRect(bx, 318 - bh, colW, bh, 3); ctx.fill(); ctx.stroke();
      }
      ctx.fillStyle = '#0f172a'; ctx.font = '700 10.5px JetBrains Mono, monospace';
      ctx.fillText(`Thermometer Code (14-tap): ${therm.split('').reverse().join('')}`, 26, 344);

    } else if (type === 'pipeline') {
      const st = (cfg.structs && cfg.structs.pipeline) || MultiADCEngine.getDefaultStruct('pipeline');
      const stages = st.stages || [1.5, 1.5, 1.5, 1.5];
      const total = stages.length + 1;
      const clk = Math.floor(buf.cycle / 4);
      const colors = ['#1d4ed8', '#059669', '#d97706', '#dc2626', '#7c3aed', '#0891b2'];
      const gap = 8;
      const bw = Math.floor((440 - gap * (total - 1)) / total);
      for (let i = 0; i < total; i++) {
        const bx = 26 + i * (bw + gap);
        const isBack = i === stages.length;
        const sid = clk - i;
        const col = colors[((sid % colors.length) + colors.length) % colors.length];
        ctx.fillStyle = isBack ? '#eff6ff' : '#f8fafc';
        ctx.strokeStyle = isBack ? '#1d4ed8' : '#059669';
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.roundRect(bx, 236, bw, 88, 6); ctx.fill(); ctx.stroke();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#0f172a'; ctx.font = '700 9.5px Inter, sans-serif';
        ctx.fillText(isBack ? `Back` : `Stg${i + 1}`, bx + bw / 2, 254);
        ctx.fillStyle = '#64748b'; ctx.font = '600 9px JetBrains Mono, monospace';
        ctx.fillText(isBack ? `${st.backendBits}b` : `${stages[i]}b`, bx + bw / 2, 269);
        if (sid >= 0) {
          ctx.fillStyle = col;
          ctx.beginPath(); ctx.roundRect(bx + 4, 282, bw - 8, 24, 8); ctx.fill();
          ctx.fillStyle = '#fff'; ctx.font = '700 9px JetBrains Mono, monospace';
          ctx.fillText(`S#${sid % 99}`, bx + bw / 2, 298);
        }
        ctx.textAlign = 'left';
      }
      ctx.fillStyle = '#475569'; ctx.font = '600 10px JetBrains Mono, monospace';
      ctx.fillText(`Concurrent Packets Flowing Across ${stages.length} MDAC Stages + Backend Flash`, 26, 348);

    } else if (type === 'twostep') {
      const st = (cfg.structs && cfg.structs.twostep) || MultiADCEngine.getDefaultStruct('twostep');
      const n1 = st.coarseBits || 5, n2 = st.fineBits || 6, ov = st.overlap || 1;
      const stepIdx = Math.floor(tick / 14) % 4;
      const phases = [`1.Coarse ${n1}b`, `2.Amp 2^${Math.max(1, n1 - ov)}`, `3.Fine ${n2}b`, `4.Overlap −${ov}b`];
      phases.forEach((lbl, idx) => {
        const bx = 26 + idx * 112;
        const on = stepIdx === idx;
        ctx.fillStyle = on ? '#1d4ed8' : '#f8fafc';
        ctx.strokeStyle = on ? '#1e40af' : '#cbd5e1';
        ctx.lineWidth = on ? 2 : 1.2;
        ctx.beginPath(); ctx.roundRect(bx, 236, 104, 34, 6); ctx.fill(); ctx.stroke();
        ctx.fillStyle = on ? '#fff' : '#334155';
        ctx.font = '700 10px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(lbl, bx + 52, 257);
        ctx.textAlign = 'left';
      });
      // Coarse bin -> Amplified Residue visual bar
      ctx.fillStyle = '#e2e8f0'; ctx.fillRect(26, 288, 440, 16);
      const cX = 26 + ((buf.lastVin + 1) / 2) * 440;
      ctx.fillStyle = '#1d4ed8'; ctx.fillRect(Math.max(26, cX - 14), 286, 28, 20);
      ctx.fillStyle = '#dcfce7'; ctx.fillRect(26, 316, 440, 16);
      const fX = 26 + ((buf.lastAux + 1) / 2) * 440;
      ctx.fillStyle = '#dc2626'; ctx.beginPath(); ctx.arc(Math.max(32, Math.min(460, fX)), 324, 6.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#475569'; ctx.font = '600 10px JetBrains Mono, monospace';
      ctx.fillText(`Coarse Window → Zoomed Residue Vres = ${buf.lastAux.toFixed(3)} V → Fine ${st.fineArch.toUpperCase()}`, 26, 352);

    } else if (type === 'dualslope') {
      const ph = buf.cycle % 36;
      const t1 = 18;
      const heldU = Math.abs(buf.lastVin);
      const t2Dur = Math.max(3, Math.round(16 * heldU));
      // Draw phase bar (T1 fixed vs T2 variable)
      ctx.fillStyle = '#eff6ff'; ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.roundRect(26, 240, 210, 44, 6); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#1d4ed8'; ctx.font = '700 11px JetBrains Mono, monospace';
      ctx.fillText(`T1: Fixed Integrate Vin`, 36, 260);
      ctx.font = '600 10px JetBrains Mono, monospace';
      ctx.fillText(`Mains 50/60Hz Integrates → 0`, 36, 276);

      const t2W = Math.max(60, Math.round(210 * (t2Dur / 18)));
      ctx.fillStyle = '#ecfdf5'; ctx.strokeStyle = '#059669';
      ctx.beginPath(); ctx.roundRect(244, 240, t2W, 44, 6); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#059669'; ctx.font = '700 11px JetBrains Mono, monospace';
      ctx.fillText(`T2 ∝ Vin`, 252, 260);
      ctx.font = '600 10px JetBrains Mono, monospace';
      ctx.fillText(`Count: ${Math.max(0, Math.min(t2Dur, ph - t1))}/${t2Dur}`, 252, 276);

      // Progress indicator
      const progX = 26 + (ph / 36) * 432;
      ctx.strokeStyle = '#dc2626'; ctx.lineWidth = 2.4;
      ctx.beginPath(); ctx.moveTo(progX, 234); ctx.lineTo(progX, 294); ctx.stroke();
      ctx.fillStyle = '#0f172a'; ctx.font = '700 10.5px JetBrains Mono, monospace';
      ctx.fillText(`Phase: ${ph <= t1 ? 'T1 RAMP UP (Vin)' : (ph <= t1 + t2Dur ? 'T2 RAMP DOWN (−Vref)' : 'ZERO-CROSS LATCHED')}  |  T2/T1 = ${(t2Dur / t1).toFixed(2)}`, 26, 336);

    } else if (type === 'iadc') {
      const ph = buf.cycle % 24;
      drawWave(24, 228, 448, 76, buf.yRaw, '#dc2626', -1.2, 1.2, true, 1.8);
      // Progress bar for M-cycle reset window
      ctx.fillStyle = '#e2e8f0'; ctx.fillRect(26, 318, 440, 14);
      ctx.fillStyle = ph === 23 ? '#dc2626' : '#1d4ed8';
      ctx.fillRect(26, 318, ((ph + 1) / 24) * 440, 14);
      ctx.fillStyle = '#0f172a'; ctx.font = '700 10px JetBrains Mono, monospace';
      ctx.fillText(`M-Cycle Integration Window: ${ph + 1}/24  ${ph === 23 ? '→ RESET INTEGRATORS & LATCH!' : ''}`, 26, 350);

    } else {
      // NS-SAR
      const st = (cfg.structs && cfg.structs.nssar) || MultiADCEngine.getDefaultStruct('nssar');
      drawWave(24, 228, 448, 92, buf.yRaw, '#dc2626', -1.2, 1.2, true, 1.9);
      ctx.fillStyle = '#0f172a'; ctx.font = '700 10.5px JetBrains Mono, monospace';
      ctx.fillText(`Noise-Shaped SAR Output Y[n] | Filter: ${st.nsFilter} (L=${st.nsOrder}) | DEM: ${st.cdacDem ? 'ON' : 'OFF'}`, 26, 346);
    }
  }

  function advanceTick() {
    tick++;
    if (currentCfg) stepSimulation(currentCfg);
  }

  function loop(ts) {
    if (!lastTs) lastTs = ts;
    const dt = Math.min(80, ts - lastTs);
    lastTs = ts;
    if (running) {
      accum += dt * speed;
      const stepMs = 42;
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
      for (let i = 0; i < 45; i++) advanceTick();
    }
    drawFrame();
  }

  function setRunning(on) { running = !!on; }
  function isRunning() { return running; }
  function stepOnce() { running = false; advanceTick(); drawFrame(); }
  function reset() { resetBuffers(); for (let i = 0; i < 20; i++) advanceTick(); drawFrame(); }
  function setSpeed(s) { speed = s; }
  function setControl(k, v) { ctrl[k] = v; drawFrame(); }

  return { init, syncConfig, setRunning, isRunning, stepOnce, reset, setSpeed, setControl };
})();
