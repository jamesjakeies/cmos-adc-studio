/**
 * Main Application Controller:
 *   - Simulink-style Modular Circuit Builder (+CT / +DT / -Stage, 1-5 bit, editable k_i/c_i/g1/k0)
 *   - 9-Language i18n Switcher
 *   - Auto Viewport & Orientation Detector (Desktop / Mobile Portrait / Mobile Landscape)
 *   - GitHub Deep Tech-Blue Default Theme + Light Mode Toggle
 */
(() => {
  const state = {
    lang: localStorage.getItem('adc_studio_lang_v2') || 'en',
    theme: localStorage.getItem('adc_studio_theme_v2') || 'light',
    adcType: 'sdm',
    nyq: { bits: 12, fs: 10e6, osr: 1, misPct: 0.25, noiseV: 1.5e-4 },
    structs: {},
    domain: 'hybrid',
    polarity: 'diff',
    bandType: 'lp',
    topoType: 'ciff',
    order: 3,
    osr: 64,
    bits: 3,
    hinf: 2.5,
    eld: 0.5,
    bwHz: 10e3,
    optZero: true,
    dwa: true,
    manualMode: false,
    stages: [
      { type: 'ct', k: 1.725, c: 1.280 },
      { type: 'dt', k: 0.809, c: 0.723 },
      { type: 'dt', k: 0.068, c: 3.067 },
    ],
    customG1: 0.0213,
    customK0: 0.600,
    selectedBlock: 'ct_int',
    phase: 'phi1',
    sfgInspKey: 'ct_int',
  };

  const t = (key) => (I18N[state.lang] && I18N[state.lang][key]) || I18N.en[key] || key;

  const PRESETS = {
    biomed:    { domain:'hybrid', polarity:'diff', bandType:'lp', topoType:'ciff', order:3, osr:64, bits:3, hinf:2.5, eld:0.5, bwVal:10,  bwUnit:1000,    optZero:true, dwa:true },
    wideband:  { domain:'ct',     polarity:'diff', bandType:'lp', topoType:'ciff', order:3, osr:32, bits:3, hinf:2.3, eld:0.5, bwVal:2,   bwUnit:1000000, optZero:true, dwa:true },
    bandpass:  { domain:'dt',     polarity:'diff', bandType:'bp', topoType:'ciff', order:4, osr:32, bits:3, hinf:2.2, eld:0.0, bwVal:1,   bwUnit:1000000, optZero:true, dwa:true },
    highorder: { domain:'hybrid', polarity:'diff', bandType:'lp', topoType:'ciff', order:4, osr:64, bits:4, hinf:2.6, eld:0.5, bwVal:100, bwUnit:1000,    optZero:true, dwa:true },
  };

  const SFG_NOTES = {
    zh: {
      adder_in:  '<strong>主输入求和节点：</strong> 将输入信号 $U$ 与主反馈 DAC 信号 $Y_{\\text{DAC}}$ 相减得到环路误差 $E_1 = U - Y_{\\text{DAC}}$。',
      ct_int:    '<strong>连续时间积分器 (CT Active-RC)：</strong> $H_{\\text{CT}}(s) = \\frac{k_i}{s T_s} = \\frac{1}{s R C}$。提供纯阻性输入与<strong>固有抗混叠滤波 (IAAF)</strong>。',
      dt_int:    '<strong>离散时间开关电容积分器 (DT SC)：</strong> $\\frac{C_s}{C_i}\\frac{z^{-1}}{1-z^{-1}}$ 或 $\\frac{C_s}{C_i}\\frac{1}{1-z^{-1}}$。增益仅依赖电容比（$<0.1\\%$），免疫 RC 漂移。',
      sampler:   '<strong>CT-to-DT 采样边界 ($T_s$ Sampler)：</strong> 位于 CT 与 DT 级之间，采样开关 $kT/C$ 噪声被前级增益整形抑制。',
      resonator: '<strong>DT 局部谐振腔 ($-g_1$)：</strong> 将 NTF 零点移至带内最优频率 $f_z \\approx \\frac{f_s}{2\\pi}\\sqrt{g_{\\text{eff}}}$，额外提升 8~12 dB SQNR。',
      adder_q:   '<strong>量化器前端求和节点 (CIFF Summer)：</strong> 汇总各级前馈 $c_1 X_1 + c_2 X_2 + \\dots - k_0 z^{-1} Y$。',
      adder_mid: '<strong>级间求和节点：</strong> 引入局部谐振反馈 $-g_1 X_L$（CIFF）或分布 DAC 反馈 $-a_i Y$（CIFB）。',
      quantizer: '<strong>多比特量化器 ($B$-bit Flash/SAR)：</strong> $Y(z) = W(z) + E(z)$。每加 1 bit 提升 $6.02\\text{ dB}$ SQNR 并降低积分器摆幅。',
      eld:       '<strong>过剩环路延迟补偿 ($-k_0 z^{-1}$)：</strong> 显式补偿 $\\tau_d$ 延迟，消除多余 $z=0$ 极点。',
      dac:       '<strong>反馈 DAC + 1 阶 DWA：</strong> 旋转指针将多比特 DAC 单元失配一阶高通整形 $(1-z^{-1})$ 推向带外。',
      bp_res:    '<strong>带通谐振器 ($f_s/4$)：</strong> 通过 $z^{-1} \\rightarrow -z^{-2}$ 将 NTF 零点搬移至 $z = \\pm j$。',
    },
    en: {
      adder_in:  '<strong>Main Input Summer:</strong> Forms loop error $E_1 = U - Y_{\\text{DAC}}$.',
      ct_int:    '<strong>CT Active-RC Integrator:</strong> $H_{\\text{CT}}(s) = \\frac{k_i}{s T_s} = \\frac{1}{s R C}$, providing resistive input & <strong>IAAF</strong> at $f_s$.',
      dt_int:    '<strong>DT Switched-Cap Integrator:</strong> $\\frac{C_s}{C_i}\\frac{z^{-1}}{1-z^{-1}}$ or $\\frac{C_s}{C_i}\\frac{1}{1-z^{-1}}$, immune to RC drift.',
      sampler:   '<strong>CT-to-DT Sampler ($T_s$):</strong> Sampling $kT/C$ noise is shaped by the preceding CT integrator gain.',
      resonator: '<strong>DT Local Resonator ($-g_1$):</strong> Places optimized NTF zeros at $f_z \\approx \\frac{f_s}{2\\pi}\\sqrt{g_{\\text{eff}}}$, adding 8–12 dB SQNR.',
      adder_q:   '<strong>Quantizer Summer (CIFF):</strong> Combines feedforward paths $c_1 X_1 + \\dots - k_0 z^{-1} Y$.',
      adder_mid: '<strong>Inter-Stage Summer:</strong> Injects local resonator feedback $-g_1$ (CIFF) or DAC feedback $-a_i$ (CIFB).',
      quantizer: '<strong>Multi-bit Quantizer ($B$-bit):</strong> $Y(z)=W(z)+E(z)$; each added bit adds $+6.02\\text{ dB}$ SQNR.',
      eld:       '<strong>ELD Compensation ($-k_0 z^{-1}$):</strong> Cancels the extra $z=0$ pole caused by $\\tau_d$ NRZ delay.',
      dac:       '<strong>Feedback DAC + 1st-Order DWA:</strong> Shapes multi-bit mismatch by $(1 - z^{-1})$ out of band.',
      bp_res:    '<strong>Bandpass Resonator ($f_s/4$):</strong> Maps $z^{-1} \\rightarrow -z^{-2}$ to place NTF zeros at $z = \\pm j$.',
    },
  };

  function typesetMath(el) {
    if (window.renderMathInElement) {
      window.renderMathInElement(el, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false },
        ],
        throwOnError: false,
      });
    }
  }

  function updateViewportBadge() {
    // Responsive layout handled seamlessly via CSS media queries
  }

  function applyLanguage() {
    document.title = t('title');
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.getAttribute('data-i18n')); });
    document.querySelectorAll('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.getAttribute('data-i18n-html')); });
    document.getElementById('phaseToggleBtn').textContent = state.phase === 'phi1' ? t('phi1Btn') : t('phi2Btn');
    typesetMath(document.getElementById('sidebar'));
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    document.getElementById('themeToggle').textContent = state.theme === 'dark' ? 'Light' : 'Dark';
  }

  function syncStagesToOrder(ntf, resetDomainTypes = false) {
    const targetN = state.bandType === 'bp' ? Math.max(1, ntf.effOrder / 2) : ntf.effOrder;
    while (state.stages.length < targetN) {
      const idx = state.stages.length;
      const typ = state.domain === 'ct' ? 'ct' : (state.domain === 'hybrid' && idx === 0 ? 'ct' : 'dt');
      state.stages.push({ type: typ, k: ntf.defaultK[idx] || 0.5, c: ntf.defaultC[idx] || 1.0 });
    }
    while (state.stages.length > targetN) state.stages.pop();
    if (resetDomainTypes) {
      state.stages.forEach((st, idx) => {
        st.type = state.domain === 'ct' ? 'ct' : (state.domain === 'hybrid' && idx === 0 ? 'ct' : 'dt');
      });
    }
    if (!state.manualMode) {
      state.stages.forEach((st, idx) => {
        st.k = ntf.defaultK[idx] || 0.5;
        st.c = ntf.defaultC[idx] || 1.0;
      });
      state.customG1 = ntf.g1;
      state.customK0 = ntf.k0;
    }
  }

  function renderStageStrip(ntf) {
    const strip = document.getElementById('stageStrip');
    const cLabel = state.topoType === 'ciff' ? 'c' : 'a';
    let html = '';
    state.stages.forEach((st, idx) => {
      html += `<div class="stage-chip">
        <div class="stage-chip-hd">
          <span>Stage ${idx + 1}</span>
          <button class="type-toggle ${st.type}" data-stage-toggle="${idx}">${st.type.toUpperCase()}</button>
        </div>
        <div class="coeff-row">
          <div class="coeff-field"><span>k${idx + 1}</span><input type="number" step="0.05" min="0.02" max="5" value="${(+st.k).toFixed(3)}" data-stage-k="${idx}"/></div>
          <div class="coeff-field"><span>${cLabel}${idx + 1}</span><input type="number" step="0.05" min="0.05" max="6" value="${(+st.c).toFixed(3)}" data-stage-c="${idx}"/></div>
        </div>
      </div>`;
    });
    // Resonator g1 & ELD k0 chip
    html += `<div class="stage-chip" style="border-color: var(--blue);">
      <div class="stage-chip-hd"><span>Loop Aux</span><span style="color:var(--cyan);font-size:10px;">${state.manualMode ? 'MANUAL' : 'AUTO'}</span></div>
      <div class="coeff-row">
        <div class="coeff-field"><span>g1</span><input type="number" step="0.005" min="0" max="0.5" value="${(+state.customG1).toFixed(4)}" id="inputG1"/></div>
        <div class="coeff-field"><span>k0</span><input type="number" step="0.05" min="0" max="2" value="${(+state.customK0).toFixed(2)}" id="inputK0"/></div>
      </div>
    </div>`;
    strip.innerHTML = html;

    // Bind per-stage CT/DT toggle & k_i/c_i editors
    strip.querySelectorAll('[data-stage-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = +btn.dataset.stageToggle;
        state.stages[i].type = state.stages[i].type === 'ct' ? 'dt' : 'ct';
        // Infer domain label
        const hasCT = state.stages.some((s) => s.type === 'ct');
        const hasDT = state.stages.some((s) => s.type === 'dt');
        state.domain = hasCT && hasDT ? 'hybrid' : (hasCT ? 'ct' : 'dt');
        document.querySelectorAll('#domainCtrl button').forEach((b) => b.classList.toggle('active', b.dataset.val === state.domain));
        updateAll();
      });
    });
    strip.querySelectorAll('[data-stage-k]').forEach((inp) => {
      inp.addEventListener('change', () => {
        state.manualMode = true;
        state.stages[+inp.dataset.stageK].k = Math.max(0.01, +inp.value || 0.5);
        updateAll();
      });
    });
    strip.querySelectorAll('[data-stage-c]').forEach((inp) => {
      inp.addEventListener('change', () => {
        state.manualMode = true;
        state.stages[+inp.dataset.stageC].c = Math.max(0.01, +inp.value || 1.0);
        updateAll();
      });
    });
    document.getElementById('inputG1').addEventListener('change', (e) => {
      state.manualMode = true;
      state.customG1 = Math.max(0, +e.target.value || 0);
      updateAll();
    });
    document.getElementById('inputK0').addEventListener('change', (e) => {
      state.manualMode = true;
      state.customK0 = Math.max(0, +e.target.value || 0);
      updateAll();
    });
  }

  function formatFreq(hz) {
    if (hz >= 1e9) return (hz / 1e9).toFixed(2) + ' GHz';
    if (hz >= 1e6) return (hz / 1e6).toFixed(2) + ' MHz';
    if (hz >= 1e3) return (hz / 1e3).toFixed(1) + ' kHz';
    return hz.toFixed(0) + ' Hz';
  }

  function drawPZMap(ntf) {
    const cv = document.getElementById('pzCanvas');
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.39;

    ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(20, cy); ctx.lineTo(W - 20, cy); ctx.moveTo(cx, 20); ctx.lineTo(cx, H - 20); ctx.stroke();
    ctx.setLineDash([5, 4]); ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#475569'; ctx.font = '11px Inter, sans-serif';
    ctx.fillText('Re(z)', W - 44, cy - 6); ctx.fillText('Im(z)', cx + 6, 26);
    ctx.fillText('+1', cx + R + 4, cy + 14); ctx.fillText('−1', cx - R - 18, cy + 14);

    ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 2.4;
    for (const z of ntf.zeros) {
      ctx.beginPath(); ctx.arc(cx + z.re * R, cy - z.im * R, 6.5, 0, 2 * Math.PI); ctx.stroke();
    }
    ctx.strokeStyle = '#dc2626'; ctx.lineWidth = 2.4;
    for (const p of ntf.poles) {
      const px = cx + p.re * R, py = cy - p.im * R;
      ctx.beginPath(); ctx.moveTo(px - 6, py - 6); ctx.lineTo(px + 6, py + 6);
      ctx.moveTo(px + 6, py - 6); ctx.lineTo(px - 6, py + 6); ctx.stroke();
    }
    ctx.font = '600 11px JetBrains Mono, monospace';
    ctx.fillStyle = '#1d4ed8'; ctx.fillText(`○ NTF Zeros (${ntf.zeros.length})`, 14, H - 28);
    ctx.fillStyle = '#dc2626'; ctx.fillText(`× NTF Poles (max |p| = ${ntf.maxPoleR.toFixed(3)})`, 14, H - 12);
  }

  function drawTFChart(cfg, ntf) {
    const cv = document.getElementById('tfCanvas');
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    const pad = { l: 48, r: 30, t: 22, b: 36 };
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;

    const minDB = -120, maxDB = 18;
    const yOf = (db) => pad.t + ph * (1 - (Math.max(minDB, Math.min(maxDB, db)) - minDB) / (maxDB - minDB));

    ctx.strokeStyle = '#eef2f7'; ctx.lineWidth = 1;
    for (let db = -120; db <= 0; db += 20) {
      const y = yOf(db);
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
      ctx.fillStyle = '#475569'; ctx.font = '10px JetBrains Mono, monospace';
      ctx.fillText(db + ' dB', 4, y + 3);
    }

    const hasCT = cfg.stages.some((s) => s.type === 'ct');
    const fMax = hasCT ? 1.25 : 0.5;
    const xOf = (fNorm) => pad.l + (fNorm / fMax) * pw;

    ctx.fillStyle = 'rgba(47, 129, 247, 0.14)';
    const bwNorm = 0.5 / cfg.osr;
    if (cfg.bandType === 'lp') ctx.fillRect(xOf(0), pad.t, Math.max(4, xOf(bwNorm) - xOf(0)), ph);
    else ctx.fillRect(xOf(0.25 - bwNorm / 2), pad.t, Math.max(4, xOf(bwNorm) - xOf(0)), ph);

    const M = 360;
    ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 2.1; ctx.beginPath();
    for (let i = 0; i <= M; i++) {
      const fn = (i / M) * fMax;
      const z = DSPEngine.cExp(2 * Math.PI * fn);
      const val = DSPEngine.cAbs(DSPEngine.cDiv(DSPEngine.evalPolyC(ntf.num, z), DSPEngine.evalPolyC(ntf.den, z)));
      const db = 20 * Math.log10(val + 1e-10);
      if (i === 0) ctx.moveTo(xOf(fn), yOf(db)); else ctx.lineTo(xOf(fn), yOf(db));
    }
    ctx.stroke();

    ctx.strokeStyle = '#059669'; ctx.lineWidth = 1.9; ctx.setLineDash([5, 3]); ctx.beginPath();
    const ctCount = cfg.stages.filter((s) => s.type === 'ct').length;
    for (let i = 0; i <= M; i++) {
      const fn = (i / M) * fMax;
      let stfMag = 1.0;
      if (ctCount > 0 && fn > 1e-4) {
        const sinc = Math.abs(Math.sin(Math.PI * fn) / (Math.PI * fn));
        stfMag = Math.pow(sinc, Math.min(2, ctCount));
      }
      const db = 20 * Math.log10(stfMag + 1e-8);
      if (i === 0) ctx.moveTo(xOf(fn), yOf(db)); else ctx.lineTo(xOf(fn), yOf(db));
    }
    ctx.stroke(); ctx.setLineDash([]);

    const Fs = 2 * cfg.osr * cfg.bwHz;
    ctx.fillStyle = '#475569'; ctx.font = '10px JetBrains Mono, monospace';
    const ticks = hasCT ? [0, 0.25, 0.5, 0.75, 1.0, 1.25] : [0, 0.125, 0.25, 0.375, 0.5];
    for (const tk of ticks) {
      const lbl = tk === 0 ? '0' : formatFreq(tk * Fs);
      ctx.fillText(lbl, xOf(tk) - 16, H - 14);
    }
    ctx.fillStyle = '#1d4ed8'; ctx.font = '600 11px Inter, sans-serif';
    ctx.fillText('— |NTF(f)|', pad.l + 8, pad.t + 14);
    ctx.fillStyle = '#059669';
    ctx.fillText('-- |STF(f)|' + (hasCT ? ' (IAAF @ Fs)' : ' (Unity DT)'), pad.l + 84, pad.t + 14);
    ctx.fillStyle = '#d97706'; ctx.font = '700 10px JetBrains Mono, monospace';
    ctx.fillText(`BW = ${formatFreq(cfg.bwHz)} | Fs = ${formatFreq(Fs)}`, pad.l + 8, pad.t + 29);
  }

  function drawPSDChart(cfg, sim, multiMeta = null) {
    const cv = document.getElementById('psdCanvas');
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    const pad = { l: 54, r: 24, t: 22, b: 42 };
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;

    const minDB = -160, maxDB = 5;
    const yOf = (db) => pad.t + ph * (1 - (Math.max(minDB, Math.min(maxDB, db)) - minDB) / (maxDB - minDB));
    const nBins = sim.psd.length - 1;
    const fsHz = multiMeta ? sim.fs : (2 * cfg.osr * cfg.bwHz);
    const bwHz = multiMeta ? sim.bw : cfg.bwHz;
    const isLog = multiMeta ? (multiMeta.group === 'non_nyquist') : (cfg.bandType === 'lp');
    const xOf = (bin) => !isLog
      ? pad.l + (bin / nBins) * pw
      : pad.l + (Math.log10(Math.max(1, bin)) / Math.log10(nBins)) * pw;

    // Horizontal dB grid
    ctx.strokeStyle = '#eef2f7'; ctx.lineWidth = 1;
    for (let db = -160; db <= 0; db += 20) {
      const y = yOf(db);
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
      ctx.fillStyle = '#475569'; ctx.font = '10px JetBrains Mono, monospace';
      ctx.fillText(db + ' dB', 6, y + 3);
    }

    // Physical Frequency X-axis grid & tick labels (updates live when BW or Fs changes!)
    const fMin = fsHz / (2 * nBins);
    const fMax = fsHz / 2;
    ctx.font = '10px JetBrains Mono, monospace';
    if (isLog) {
      const dMin = Math.ceil(Math.log10(Math.max(1e-3, fMin)));
      const dMax = Math.floor(Math.log10(Math.max(1, fMax)));
      for (let dec = dMin; dec <= dMax; dec++) {
        const f = Math.pow(10, dec);
        const bin = (f / fMax) * nBins;
        if (bin >= 1 && bin <= nBins) {
          const x = xOf(bin);
          ctx.strokeStyle = '#eef2f7'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, pad.t + ph); ctx.stroke();
          ctx.fillStyle = '#475569';
          ctx.fillText(formatFreq(f), x - 18, pad.t + ph + 14);
        }
      }
      // Also label Fs/2 at right edge
      ctx.fillStyle = '#475569';
      ctx.fillText(formatFreq(fMax), W - pad.r - 44, pad.t + ph + 14);
    } else {
      for (let k = 0; k <= 4; k++) {
        const bin = (k / 4) * nBins;
        const x = xOf(bin);
        ctx.strokeStyle = '#eef2f7'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, pad.t + ph); ctx.stroke();
        ctx.fillStyle = '#475569';
        ctx.fillText(k === 0 ? '0' : formatFreq((k / 4) * fMax), Math.min(W - pad.r - 42, Math.max(pad.l, x - 18)), pad.t + ph + 14);
      }
    }

    // Shaded signal passband
    ctx.fillStyle = 'rgba(47, 129, 247, 0.14)';
    ctx.fillRect(xOf(sim.loBin), pad.t, Math.max(3, xOf(sim.hiBin) - xOf(sim.loBin)), ph);

    // Bold vertical BW boundary marker with live physical frequency
    const xBW = xOf(sim.hiBin);
    ctx.strokeStyle = '#d97706'; ctx.lineWidth = 1.6; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(xBW, pad.t + 22); ctx.lineTo(xBW, pad.t + ph); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#b45309'; ctx.font = '700 10.5px JetBrains Mono, monospace';
    ctx.fillText(`BW = ${formatFreq(bwHz)}`, Math.min(W - 120, Math.max(pad.l + 4, xBW - 30)), pad.t + 34);

    // Spectrum trace
    ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 1.45; ctx.beginPath();
    for (let i = 1; i <= nBins; i++) {
      const x = xOf(i), y = yOf(sim.psd[i]);
      if (i === 1) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.fillStyle = '#0f172a'; ctx.font = '600 11.5px JetBrains Mono, monospace';
    if (multiMeta) {
      ctx.fillText(
        `${multiMeta.name} | SNDR=${sim.sndr.toFixed(2)} dB | ENOB=${sim.enob.toFixed(2)} b | SFDR=${sim.sfdr.toFixed(1)} dBc | BW=${formatFreq(bwHz)} | Fs=${formatFreq(fsHz)}`,
        pad.l + 8, pad.t + 14
      );
      ctx.fillStyle = '#475569'; ctx.font = '10.5px Inter, sans-serif';
      ctx.fillText(
        isLog ? `Physical Frequency (Log Scale, ${formatFreq(fMin)} → Fs/2 = ${formatFreq(fMax)}, OSR = ${sim.osr})` : `Physical Frequency (Linear Scale, 0 → Fs/2 = ${formatFreq(fMax)}, Nyquist-Rate)`,
        W / 2 - 170, H - 6
      );
    } else {
      ctx.fillText(
        `SQNR=${sim.unstable ? 'UNSTABLE' : sim.sqnr.toFixed(2) + ' dB'} | ENOB=${sim.unstable ? '--' : sim.enob.toFixed(2) + ' b'} | BW=${formatFreq(bwHz)} | Fs=${formatFreq(fsHz)} | ${cfg.bits}-bit ${cfg.dwa && cfg.bits > 1 ? 'DWA' : 'NoDWA'}`,
        pad.l + 8, pad.t + 14
      );
      ctx.fillStyle = '#475569'; ctx.font = '10.5px Inter, sans-serif';
      ctx.fillText(
        isLog ? `Physical Frequency (Log Scale, ${formatFreq(fMin)} → Fs/2 = ${formatFreq(fMax)}, OSR = ${cfg.osr})` : `Physical Frequency (Linear Scale, 0 → Fs/2 = ${formatFreq(fMax)}, Bandpass @ Fs/4 = ${formatFreq(fsHz / 4)})`,
        W / 2 - 175, H - 6
      );
    }
  }

  function renderMathTab(cfg, ntf, sim) {
    const Fs = 2 * cfg.osr * cfg.bwHz;
    const Ts = 1 / Fs;
    const L = ntf.effOrder;
    const Lth = cfg.bandType === 'bp' ? L / 2 : L;
    const R1 = cfg.bwHz <= 50e3 ? 20e3 : 4e3;
    const k1 = (cfg.stages[0] && cfg.stages[0].k) || 1.725;
    const Cint1 = Ts / (k1 * R1);
    const g1Val = state.customG1 > 0 ? state.customG1 : ntf.g1;
    const Ci2 = g1Val > 0 ? 25e-15 / Math.max(0.01, g1Val * 10) : 1.0e-12;

    const container = document.getElementById('mathContainer');
    container.innerHTML = `
      <div class="math-card">
        <h4>${t('m1Title')}</h4>
        <p>$$Y(z) = \\mathrm{STF}(z)\\,U(z) + \\mathrm{NTF}(z)\\,E(z)$$</p>
        <p>${cfg.bandType === 'lp'
          ? `$$\\mathrm{NTF}(z) = \\frac{${cfg.optZero && L >= 2 ? `(z-1)^{${L - 2}}(z^2 - (2 - g_{\\text{eff}})z + 1)` : `(z-1)^{${L}}`}}{D_{${L}}(z)}, \\quad H_\\infty = ${cfg.hinf.toFixed(1)}$$`
          : `$$\\mathrm{NTF}_{\\text{BP}}(z) = \\left.\\mathrm{NTF}_{\\text{LP}}(z)\\right|_{z^{-1}\\rightarrow -z^{-2}} = \\frac{(1 + z^{-2})^{${Lth}}}{D_{${L}}(z)}$$`
        }</p>
      </div>
      <div class="math-card">
        <h4>${t('m2Title')}</h4>
        <p>$$\\mathrm{SQNR}_{\\text{ideal}} = 6.02B + 1.76 - 10\\log_{10}\\!\\left(\\frac{\\pi^{2L_{\\text{eff}}}}{2L_{\\text{eff}}+1}\\right) + (20L_{\\text{eff}}+10)\\log_{10}(\\mathrm{OSR}) ${cfg.optZero && Lth >= 2 ? '+ \\Delta_{\\text{opt}}' : ''}$$</p>
        <p>$$\\mathrm{SQNR}_{\\text{theory}} \\approx ${sim.sqnrTheory.toFixed(1)}\\text{ dB}, \\quad \\mathrm{SQNR}_{\\text{sim}} = ${sim.sqnr.toFixed(1)}\\text{ dB}, \\quad \\mathrm{ENOB} = ${sim.enob.toFixed(2)}\\text{ bit}$$</p>
      </div>
      <div class="math-card">
        <h4>${t('m3Title')} ($\\tau_d = ${cfg.eld}\\,T_s$)</h4>
        <p>$$H_{\\text{CT1}}(z) = k_1\\frac{(1 - \\tau_d)z + \\tau_d}{z(z - 1)}, \\qquad k_0 = \\tau_d\\,k_1(c_1 - c_2 k_2) \\approx ${(+state.customK0).toFixed(3)}$$</p>
      </div>
      <div class="math-card">
        <h4>${t('m4Title')} ($f_s = ${formatFreq(Fs)}$)</h4>
        <p>$$k_1 = \\frac{T_s}{R_1 C_{\\text{int1}}}, \\quad k_2 = \\frac{C_{s2}}{C_{i2}}, \\quad g_1 = \\frac{C_{g1}}{C_{i2}}, \\quad f_z \\approx \\frac{f_s}{2\\pi}\\sqrt{g_1 k_3}$$</p>
        <table class="param-table">
          <thead><tr><th>${t('thComp')}</th><th>${t('thForm')}</th><th>${t('thVal')}</th></tr></thead>
          <tbody>
            <tr><td>${t('r1Name')}</td><td>$16 k_B T R_1 \\cdot \\mathrm{BW}$</td><td><strong>${(R1 / 1e3).toFixed(1)} kΩ</strong> (${Math.pow(2, cfg.bits) - 1} DAC units)</td></tr>
            <tr><td>${t('c1Name')}</td><td>$T_s / (k_1 R_1)$</td><td><strong>${(Cint1 * 1e12).toFixed(2)} pF</strong></td></tr>
            <tr><td>${t('cgName')}</td><td>$g_1 = C_{g1}/C_{i2}$</td><td><strong>${g1Val > 0 ? `25 fF / ${(Ci2 * 1e12).toFixed(2)} pF` : t('disabled')}</strong></td></tr>
            <tr><td>${t('gbwName')}</td><td>$\\mathrm{GBW} \\gtrsim 6 \\sim 8\\,f_s$</td><td><strong>${formatFreq(7 * Fs)}</strong></td></tr>
          </tbody>
        </table>
      </div>
    `;
    typesetMath(container);
  }

  let lastMetricsRows = [];

  function drawDRChart(drRes) {
    const cv = document.getElementById('drCanvas');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    const pad = { l: 50, r: 22, t: 28, b: 38 };
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;

    const minAmp0 = drRes.minAmp0dB !== undefined ? drRes.minAmp0dB : -drRes.dr;
    const minX = Math.min(-60, Math.floor((minAmp0 - 10) / 10) * 10);
    const maxX = 4;
    const maxY = Math.max(80, Math.ceil((drRes.peakSNDR + 12) / 20) * 20);
    const minY = -8;
    const xOf = (db) => pad.l + ((db - minX) / (maxX - minX)) * pw;
    const yOf = (sn) => pad.t + ph * (1 - (Math.max(minY, Math.min(maxY, sn)) - minY) / (maxY - minY));

    // Grid
    ctx.strokeStyle = '#eef2f7'; ctx.lineWidth = 1;
    for (let yv = 0; yv <= maxY; yv += 20) {
      const y = yOf(yv);
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
      ctx.fillStyle = '#475569'; ctx.font = '10px JetBrains Mono, monospace';
      ctx.fillText(yv + ' dB', 4, y + 3);
    }
    const xStep = (maxX - minX) > 130 ? 30 : 20;
    for (let xv = 0; xv >= minX; xv -= xStep) {
      const x = xOf(xv);
      ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, H - pad.b); ctx.stroke();
      ctx.fillStyle = '#475569'; ctx.font = '10px JetBrains Mono, monospace';
      ctx.fillText(xv + '', x - 12, H - 18);
    }

    // Highlight SNR = 0 dB horizontal reference line
    const y0 = yOf(0);
    ctx.strokeStyle = '#64748b'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(pad.l, y0); ctx.lineTo(W - pad.r, y0); ctx.stroke();

    // Ideal 1:1 DR slope dashed line from SNR = 0 dB (minAmp0) to 0 dBFS
    ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1.3; ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(xOf(minAmp0), yOf(0));
    ctx.lineTo(xOf(0), yOf(drRes.dr));
    ctx.stroke();
    ctx.setLineDash([]);

    // Measured SNDR vs Amplitude curve
    ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 2.2;
    ctx.beginPath();
    drRes.points.forEach((pt, idx) => {
      const x = xOf(pt.ampDB), y = yOf(pt.sndr);
      if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Data points + Peak MSA highlight
    drRes.points.forEach((pt) => {
      const x = xOf(pt.ampDB), y = yOf(pt.sndr);
      const isPeak = pt.ampDB === drRes.msaDB && !pt.unstable;
      ctx.fillStyle = pt.unstable ? '#dc2626' : (isPeak ? '#15803d' : '#1d4ed8');
      ctx.beginPath(); ctx.arc(x, y, isPeak ? 5.5 : 3.2, 0, 2 * Math.PI); ctx.fill();
    });

    // Mark SNR = 0 dB minimum input amplitude crossing point + DR span
    const xMin0 = xOf(minAmp0);
    const xFS = xOf(0);
    ctx.strokeStyle = '#d97706'; ctx.lineWidth = 1.6; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(xMin0, pad.t + 26); ctx.lineTo(xMin0, H - pad.b); ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#d97706';
    ctx.beginPath(); ctx.arc(xMin0, y0, 5, 0, 2 * Math.PI); ctx.fill();

    // DR horizontal span indicator right on SNR = 0 dB line
    ctx.strokeStyle = '#d97706'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(xMin0 + 5, y0); ctx.lineTo(xFS - 2, y0); ctx.stroke();
    ctx.fillStyle = '#b45309'; ctx.font = '700 10.5px JetBrains Mono, monospace';
    ctx.fillText(`Min Ain = ${minAmp0.toFixed(2)} dBFS (SNR=0 dB)`, Math.min(W - 230, Math.max(pad.l + 4, xMin0 + 6)), y0 - 8);

    ctx.fillStyle = '#0f172a'; ctx.font = '700 11px JetBrains Mono, monospace';
    ctx.fillText(
      `DR = ${drRes.dr.toFixed(2)} dB  |  Peak SNDR = ${drRes.peakSNDR.toFixed(2)} dB @ MSA = ${drRes.msaDB.toFixed(1)} dBFS`,
      pad.l + 6, 17
    );
    ctx.fillStyle = '#475569'; ctx.font = '10.5px Inter, sans-serif';
    ctx.fillText('Input Amplitude (dBFS)', W / 2 - 55, H - 4);
  }

  function renderMetricsTable(cfg, ntf, sim, drRes) {
    const tbody = document.getElementById('metricsTableBody');
    if (!tbody) return;
    const Fs = 2 * cfg.osr * cfg.bwHz;
    const fmt = (v, unit, dec = 2) => (sim.unstable || !Number.isFinite(v) ? 'N/A' : `${v.toFixed(dec)} ${unit}`);

    lastMetricsRows = [
      ['Dynamic Range (DR)', `${drRes.dr.toFixed(2)} dB`, `0 dBFS down to SNR = 0 dB (${(-drRes.dr).toFixed(2)} dBFS)`],
      ['Min Input Amp (SNR = 0 dB)', `${(-drRes.dr).toFixed(2)} dBFS`, 'Minimum detectable input amplitude where SNR/SNDR = 0 dB'],
      ['Peak SNDR (SINAD)', `${drRes.peakSNDR.toFixed(2)} dB`, `Measured peak at MSA = ${drRes.msaDB.toFixed(1)} dBFS`],
      ['Peak ENOB', `${drRes.peakENOB.toFixed(2)} bits`, '(Peak SNDR − 1.76) / 6.02'],
      ['Max Stable Amp (MSA)', `${drRes.msaDB.toFixed(1)} dBFS`, 'Highest stable input before overload drop'],
      ['SNR (Noise-Only)', fmt(sim.snr, 'dB'), 'Signal-to-Noise Ratio excluding 2nd–5th harmonics'],
      ['SFDR', fmt(sim.sfdr, 'dBc'), 'Spurious-Free Dynamic Range (in-band)'],
      ['THD', fmt(sim.thd, 'dB'), 'Total Harmonic Distortion (HD2–HD5)'],
      ['In-Band NSD', fmt(sim.nsd, 'dBFS/Hz', 1), 'Noise Spectral Density (−SNDR − 10·log10(BW))'],
      ['IAAF Rejection @ Fs', sim.iaaf > 0 ? `${sim.iaaf.toFixed(1)} dB` : '0.0 dB (DT)', 'Implicit Anti-Aliasing Filtering from CT stage(s)'],
      ['Theoretical SQNR', `${sim.sqnrTheory.toFixed(2)} dB`, `Ideal L=${ntf.effOrder}, OSR=${cfg.osr}, B=${cfg.bits}-bit`],
      ['BW / Fs / OSR', `${formatFreq(cfg.bwHz)} / ${formatFreq(Fs)} / ${cfg.osr}`, `${cfg.bandType.toUpperCase()} • ${cfg.topoType.toUpperCase()} • ${cfg.polarity === 'diff' ? 'Diff' : 'SE'}`],
    ];

    tbody.innerHTML = lastMetricsRows
      .map(([m, v, note]) => `<tr><td><strong>${m}</strong></td><td style="font-family:'JetBrains Mono',monospace;color:var(--blue);font-weight:700;">${v}</td><td style="color:var(--text-muted);font-size:11.5px;">${note}</td></tr>`)
      .join('');
  }

  function renderMetricsTableMulti(meta, params, sim, drRes) {
    const tbody = document.getElementById('metricsTableBody');
    if (!tbody) return;
    const catText = meta.group === 'nyquist' ? t('taxNyq') : t('taxNonNyq');
    const dispName = MultiADCEngine.getDisplayName(state.adcType, state.lang);
    const fmt = (v, unit, dec = 2) => (!Number.isFinite(v) ? 'N/A' : `${v.toFixed(dec)} ${unit}`);

    lastMetricsRows = [
      ['ADC Category', catText, dispName],
      ['Dynamic Range (DR)', `${drRes.dr.toFixed(2)} dB`, `0 dBFS down to SNR = 0 dB (${(-drRes.dr).toFixed(2)} dBFS)`],
      ['Min Input Amp (SNR = 0 dB)', `${(-drRes.dr).toFixed(2)} dBFS`, 'Minimum detectable input amplitude where SNR/SNDR = 0 dB'],
      ['Peak SNDR (SINAD)', `${drRes.peakSNDR.toFixed(2)} dB`, `Measured peak at MSA = ${drRes.msaDB.toFixed(1)} dBFS`],
      ['Peak ENOB', `${drRes.peakENOB.toFixed(2)} bits`, '(Peak SNDR − 1.76) / 6.02'],
      ['Max Stable Amp (MSA)', `${drRes.msaDB.toFixed(1)} dBFS`, 'Full-scale input level without clipping'],
      ['SNR (Noise-Only)', fmt(sim.snr, 'dB'), 'Signal-to-Noise Ratio excluding 2nd–5th harmonics'],
      ['SFDR', fmt(sim.sfdr, 'dBc'), 'Spurious-Free Dynamic Range (in-band)'],
      ['THD', fmt(sim.thd, 'dB'), 'Total Harmonic Distortion (HD2–HD5 from mismatch/INL)'],
      ['In-Band NSD', fmt(sim.nsd, 'dBFS/Hz', 1), 'Noise Spectral Density (−SNDR − 10·log10(BW))'],
      ['Theoretical SQNR', `${sim.sqnrTheory.toFixed(2)} dB`, `Ideal N=${params.bits}-bit, OSR=${sim.osr}`],
      ['BW / Fs / OSR', `${formatFreq(sim.bw)} / ${formatFreq(sim.fs)} / ${sim.osr}`, `Mismatch σ=${params.misPct.toFixed(2)}% • Noise=${Math.round(params.noiseV * 1e6)} µV`],
    ];

    tbody.innerHTML = lastMetricsRows
      .map(([m, v, note]) => `<tr><td><strong>${m}</strong></td><td style="font-family:'JetBrains Mono',monospace;color:var(--blue);font-weight:700;">${v}</td><td style="color:var(--text-muted);font-size:11.5px;">${note}</td></tr>`)
      .join('');
  }

  function exportMetricsCSV() {
    if (!lastMetricsRows.length) return;
    const lines = ['Metric,Measured_Value,Description', ...lastMetricsRows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = state.adcType === 'sdm'
      ? `cmos_sdm_L${state.order}_OSR${state.osr}_${state.bits}bit_metrics.csv`
      : `cmos_${state.adcType}_${state.nyq.bits}bit_metrics.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function getStruct(type) {
    if (!state.structs[type]) state.structs[type] = MultiADCEngine.getDefaultStruct(type);
    return state.structs[type];
  }

  function renderArchBuilder(type) {
    const box = document.getElementById('archBuilderBox');
    if (!box) return;
    const st = getStruct(type);
    const pills = (key, label, opts) => `
      <div class="arch-ctrl">
        <label>${label}</label>
        <div class="arch-pills">
          ${opts.map(([v, txt]) => `<button data-skey="${key}" data-sval="${v}" class="${String(st[key]) === String(v) ? 'active' : ''}">${txt}</button>`).join('')}
        </div>
      </div>`;

    let body = '';
    if (type === 'sar') {
      body = `<div class="arch-builder-grid">
        ${pills('dacTopo', t('lblSarDac'), [['binary', 'Binary'], ['split', 'Split-Cap (Bridge)'], ['c2c', 'C-2C Ladder']])}
        ${pills('switchScheme', t('lblSarSw'), [['monotonic', 'Monotonic (Vcm)'], ['mcs', 'MCS'], ['conv', 'Conventional']])}
        ${pills('redundancy', t('lblSarRed'), [[0, '0-bit'], [1, '+1-bit'], [2, '+2-bit']])}
        ${pills('polarity', t('lblSarPol'), [['diff', t('polDiff')], ['se', t('polSE')]])}
      </div>`;
    } else if (type === 'flash') {
      body = `<div class="arch-builder-grid">
        ${pills('folding', t('lblFlashFold'), [[1, '1× (Pure Flash)'], [2, '2× Folding'], [4, '4× Folding']])}
        ${pills('interp', t('lblFlashInterp'), [[1, '1×'], [2, '2× Interp'], [4, '4× Interp']])}
        ${pills('preamp', t('lblFlashPre'), [['avg', 'Pre-Amp + Averaging'], ['latch', 'Dynamic Latch Only']])}
        ${pills('encoder', t('lblFlashEnc'), [['wallace', 'Wallace Tree'], ['fat', 'FAT Tree'], ['rom', 'ROM']])}
      </div>`;
    } else if (type === 'pipeline') {
      const stages = st.stages || [1.5, 1.5, 1.5, 1.5];
      const stageChips = stages.map((b, idx) =>
        `<div class="pipe-chip"><span>Stg ${idx + 1}</span><button data-pipe-cycle="${idx}" title="1.5b / 2.5b / 3.5b">${b}b</button></div>`
      ).join('');
      body = `<div class="arch-builder-grid" style="margin-bottom:8px;">
        <div class="builder-actions">
          <button class="blog-btn primary" id="pipeAddBtn">${t('btnPipeAdd')}</button>
          <button class="blog-btn danger" id="pipeDelBtn">${t('btnPipeDel')}</button>
        </div>
        ${pills('backendBits', t('lblPipeBack'), [[2, '2-bit'], [3, '3-bit'], [4, '4-bit']])}
        ${pills('digCorr', t('lblPipeCorr'), [[true, 'ON'], [false, 'OFF']])}
        ${pills('stageScaling', t('lblPipeScale'), [['tapered', 'Tapered'], ['uniform', 'Uniform']])}
      </div>
      <div class="pipe-stage-strip">${stageChips}<span style="font-size:11px;color:var(--text-muted);">${t('pipeHint')}</span></div>`;
    } else if (type === 'twostep') {
      body = `<div class="arch-builder-grid">
        ${pills('coarseBits', t('lblTsCoarse'), [[3, '3b'], [4, '4b'], [5, '5b'], [6, '6b'], [7, '7b']])}
        ${pills('fineBits', t('lblTsFine'), [[3, '3b'], [4, '4b'], [5, '5b'], [6, '6b'], [7, '7b']])}
        ${pills('overlap', t('lblTsOv'), [[0, '0b'], [1, '1b'], [2, '2b']])}
        ${pills('fineArch', t('lblTsArch'), [['flash', 'Fine Flash'], ['sar', 'Fine SAR (Hybrid)']])}
        ${pills('resAmp', t('lblTsAmp'), [['active', 'Closed-Loop OTA'], ['open', 'Open-Loop / Dynamic']])}
      </div>`;
    } else if (type === 'dualslope') {
      body = `<div class="arch-builder-grid">
        ${pills('slopeMode', t('lblDsMode'), [['dual', 'Dual-Slope'], ['quad', 'Quad-Slope'], ['multi', 'Multi-Slope']])}
        ${pills('mainsRej', t('lblDsMains'), [['50hz', '20 ms (50 Hz)'], ['60hz', '16.67 ms (60 Hz)'], ['both', '100 ms (50+60 Hz)']])}
        ${pills('autoZero', t('lblDsAz'), [[true, 'ON'], [false, 'OFF']])}
      </div>`;
    } else if (type === 'iadc') {
      body = `<div class="arch-builder-grid">
        ${pills('iadcOrder', t('lblIadcOrd'), [[1, 'L=1'], [2, 'L=2'], [3, 'L=3']])}
        ${pills('iadcDomain', t('lblIadcDom'), [['dt', t('domDT')], ['ct', t('domCT')], ['hybrid', t('domHybrid')]])}
        ${pills('iadcBits', t('lblIadcBits'), [[1, '1-bit'], [2, '2-bit'], [3, '3-bit'], [4, '4-bit']])}
        ${pills('decimFilter', t('lblIadcDec'), [['coi', 'CoI'], ['sinc', 'Sinc^L'], ['optfir', 'Optimal FIR']])}
      </div>`;
    } else if (type === 'nssar') {
      body = `<div class="arch-builder-grid">
        ${pills('nsOrder', t('lblNsOrd'), [[1, 'L=1 (20 dB/dec)'], [2, 'L=2 (40 dB/dec)'], [3, 'L=3 (60 dB/dec)']])}
        ${pills('nsFilter', t('lblNsFilt'), [['passive', 'Passive SC (EF)'], ['active', 'Active OTA (CIFF)'], ['dynamp', 'Dynamic Amp (EF)']])}
        ${pills('sarBits', t('lblNsSarB'), [[6, '6b'], [8, '8b'], [10, '10b'], [12, '12b']])}
        ${pills('cdacDem', t('lblNsDem'), [[true, 'ON'], [false, 'OFF']])}
      </div>`;
    }

    const dispName = MultiADCEngine.getDisplayName(type, state.lang);
    box.innerHTML = `
      <div class="arch-builder-hd">
        <span>${t('archBuilderTitle')} — ${dispName}</span>
        <div class="builder-actions">
          <button class="blog-btn" id="archResetBtn">${t('btnResetStruct')}</button>
          <button class="blog-btn primary" id="archSimBtn">${t('btnRunSim')}</button>
        </div>
      </div>
      ${body}`;

    // Bind pill buttons
    box.querySelectorAll('[data-skey]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.skey;
        let v = btn.dataset.sval;
        if (v === 'true') v = true;
        else if (v === 'false') v = false;
        else if (!Number.isNaN(Number(v))) v = Number(v);
        st[k] = v;
        if (k === 'sarBits') {
          state.nyq.bits = v;
          document.getElementById('nyqBits').value = v;
        }
        updateAll();
      });
    });

    // Pipeline stage add/remove/cycle bindings
    const addBtn = document.getElementById('pipeAddBtn');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        if (st.stages.length < 7) { st.stages.push(1.5); updateAll(); }
      });
    }
    const delBtn = document.getElementById('pipeDelBtn');
    if (delBtn) {
      delBtn.addEventListener('click', () => {
        if (st.stages.length > 2) { st.stages.pop(); updateAll(); }
      });
    }
    box.querySelectorAll('[data-pipe-cycle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = +btn.dataset.pipeCycle;
        const cur = st.stages[i];
        st.stages[i] = cur === 1.5 ? 2.5 : (cur === 2.5 ? 3.5 : 1.5);
        updateAll();
      });
    });

    document.getElementById('archResetBtn').addEventListener('click', () => {
      state.structs[type] = MultiADCEngine.getDefaultStruct(type);
      updateAll();
    });
    document.getElementById('archSimBtn').addEventListener('click', () => {
      updateAll();
      const simEl = document.getElementById('sec-sim');
      if (simEl) simEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  function setModeVisibility(isSDM) {
    const show = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; };
    show('sdmPresetsCard', isSDM);
    show('sdmControls', isSDM);
    show('nonSdmControls', !isSDM);
    show('sec-blocks', isSDM);
    show('pzCard', isSDM);
    show('tfCard', isSDM);
    show('archBuilderBox', !isSDM);
    const builderBox = document.querySelector('#sec-sfg > .builder-box:not(#archBuilderBox)');
    if (builderBox) builderBox.style.display = isSDM ? '' : 'none';
    const meta = MultiADCEngine.CATALOG[state.adcType];
    show('nyqOsrGroup', !isSDM && meta && meta.group === 'non_nyquist');
  }

  function loadNonSDMDefaults(type) {
    const meta = MultiADCEngine.CATALOG[type];
    if (!meta) return;
    state.nyq = { bits: meta.bits, fs: meta.fs, osr: meta.osr, misPct: meta.misPct, noiseV: meta.noiseV };
    document.getElementById('nyqBits').value = meta.bits;
    let unit = 1e6;
    if (meta.fs >= 1e9) unit = 1e9;
    else if (meta.fs < 1e6) unit = 1e3;
    document.getElementById('nyqFsUnit').value = String(unit);
    document.getElementById('nyqFsVal').value = +(meta.fs / unit).toFixed(2);
    document.getElementById('nyqOsr').value = Math.max(2, Math.min(8, Math.round(Math.log2(Math.max(4, meta.osr)))));
    document.getElementById('nyqMis').value = meta.misPct;
    document.getElementById('nyqNoise').value = Math.round(meta.noiseV * 1e6);
  }

  function updateNonSDM() {
    const type = state.adcType;
    const meta = MultiADCEngine.CATALOG[type];
    const struct = getStruct(type);
    const params = { ...state.nyq, group: meta.group, struct };
    const effB = MultiADCEngine.getEffectiveBits(type, params);
    const osr = meta.group === 'nyquist' ? 1 : Math.max(4, params.osr);
    const bw = params.fs / (2 * osr);

    document.getElementById('nyqBits').value = Math.max(4, Math.min(16, effB));
    document.getElementById('nyqBitsVal').textContent = `${effB}-bit`;
    document.getElementById('nyqBwDisplay').textContent = `BW = ${formatFreq(bw)}`;
    document.getElementById('nyqOsrVal').textContent = `${osr}`;
    document.getElementById('nyqMisVal').textContent = `${params.misPct.toFixed(2)}%`;
    document.getElementById('nyqNoiseVal').textContent = `${Math.round(params.noiseV * 1e6)} µV`;

    renderArchBuilder(type);

    const sim = MultiADCEngine.simulate(type, params);
    const drRes = MultiADCEngine.runDRSweep(type, params);

    document.getElementById('kpiSqnr').textContent = `${sim.sndr.toFixed(1)} dB`;
    document.getElementById('kpiEnob').textContent = `${sim.enob.toFixed(2)} bit`;
    document.getElementById('kpiTheory').textContent = `${sim.sqnrTheory.toFixed(1)} dB`;
    const stEl = document.getElementById('kpiStable');
    stEl.textContent = meta.group === 'nyquist' ? 'Nyquist ✓' : 'Oversampled ✓';
    stEl.style.color = 'var(--green)';

    const dispName = MultiADCEngine.getDisplayName(type, state.lang);
    document.getElementById('sfgSummaryBadge').textContent =
      `${meta.group === 'nyquist' ? 'NYQUIST' : 'NON-NYQUIST'} • ${dispName} • ${effB}-bit • Fs=${formatFreq(params.fs)}`;

    document.getElementById('sfgContainer').innerHTML = MultiADCEngine.renderDiagram(type, params);
    const insp = document.getElementById('sfgInspectorBody');
    const catLbl = meta.group === 'nyquist' ? t('taxNyq') : t('taxNonNyq');
    insp.innerHTML = state.lang === 'zh'
      ? `<strong>${dispName}</strong> (${catLbl}) — 典型精度 <strong>${meta.res}</strong>，典型速度 <strong>${meta.speed}</strong>。当前结构有效位数 <strong>${effB}-bit</strong>，仿真 <code>Fs = ${formatFreq(sim.fs)}</code>，<code>BW = ${formatFreq(sim.bw)}</code>，实测 <strong>SNDR = ${sim.sndr.toFixed(2)} dB</strong>（ENOB = ${sim.enob.toFixed(2)} bits），<strong>DR = ${drRes.dr.toFixed(2)} dB</strong>。`
      : `<strong>${dispName}</strong> (${catLbl}) — Typical resolution: <strong>${meta.res}</strong>, speed: <strong>${meta.speed}</strong>. Current structure: <strong>${effB}-bit</strong>, <code>Fs = ${formatFreq(sim.fs)}</code>, <code>BW = ${formatFreq(sim.bw)}</code>, measured <strong>SNDR = ${sim.sndr.toFixed(2)} dB</strong> (ENOB = ${sim.enob.toFixed(2)} bits), <strong>DR = ${drRes.dr.toFixed(2)} dB</strong>.`;

    drawPSDChart(state, sim, { ...meta, name: dispName });
    drawDRChart(drRes);
    renderMetricsTableMulti(meta, { ...params, bits: effB }, sim, drRes);

    const mathBox = document.getElementById('mathContainer');
    mathBox.innerHTML = MultiADCEngine.getMathHTML(type, params, sim, state.lang);
    typesetMath(mathBox);
    if (window.AnimEngine) {
      const df = document.getElementById('animDigFilter');
      if (df) df.style.display = 'none';
      AnimEngine.syncConfig(state, state.lang);
    }
  }

  function updateAll(resetDomainTypes = false) {
    const isSDM = state.adcType === 'sdm';
    setModeVisibility(isSDM);
    if (!isSDM) {
      updateNonSDM();
      return;
    }

    const Fs = 2 * state.osr * state.bwHz;
    document.getElementById('orderVal').textContent = `${state.order} ${t('orderUnit')}`;
    document.getElementById('osrVal').textContent = `${state.osr}`;
    document.getElementById('bitsVal').textContent = `${state.bits}-bit (${Math.pow(2, state.bits)} ${t('levelsUnit')})`;
    document.getElementById('hinfVal').textContent = state.hinf.toFixed(2);
    document.getElementById('eldVal').textContent = `${state.eld.toFixed(2)} Ts`;
    document.getElementById('fsDisplay').textContent = `Fs = ${formatFreq(Fs)}`;
    document.querySelectorAll('#bitQuickBar button').forEach((b) => b.classList.toggle('active', +b.dataset.b === state.bits));

    const ntf = DSPEngine.synthesizeNTF(state);
    syncStagesToOrder(ntf, resetDomainTypes);
    const sim = DSPEngine.simulateModulator(state, ntf);
    const drRes = DSPEngine.runDynamicRangeSweep(state, ntf);

    document.getElementById('kpiSqnr').textContent = sim.unstable ? 'Unstable' : `${sim.sqnr.toFixed(1)} dB`;
    document.getElementById('kpiEnob').textContent = sim.unstable ? '--' : `${sim.enob.toFixed(2)} bit`;
    document.getElementById('kpiTheory').textContent = `${sim.sqnrTheory.toFixed(1)} dB`;
    const stEl = document.getElementById('kpiStable');
    const ok = !sim.unstable && ntf.stable;
    stEl.textContent = ok ? t('stableOk') : t('stableWarn');
    stEl.style.color = ok ? 'var(--green)' : 'var(--red)';

    document.getElementById('sfgSummaryBadge').textContent =
      `L=${ntf.effOrder} • ${state.stages.map((s) => s.type.toUpperCase()).join('+')} • ${state.bits}-bit • ${state.polarity === 'diff' ? 'DIFF' : 'SE'}`;

    renderStageStrip(ntf);

    const sfgBox = document.getElementById('sfgContainer');
    sfgBox.innerHTML = Diagrams.renderFullSFG(state, ntf);
    sfgBox.querySelectorAll('.svg-clickable').forEach((g) => {
      g.addEventListener('click', () => {
        state.sfgInspKey = g.getAttribute('data-block');
        updateInspector();
      });
    });
    updateInspector();
    updateBlockViewer();
    drawPZMap(ntf);
    drawTFChart(state, ntf);
    drawPSDChart(state, sim);
    drawDRChart(drRes);
    renderMetricsTable(state, ntf, sim, drRes);
    renderMathTab(state, ntf, sim);
    if (window.AnimEngine) {
      const df = document.getElementById('animDigFilter');
      if (df) df.style.display = '';
      AnimEngine.syncConfig(state, state.lang);
    }
  }

  function updateInspector() {
    const el = document.getElementById('sfgInspectorBody');
    const dict = state.lang === 'zh' ? SFG_NOTES.zh : SFG_NOTES.en;
    el.innerHTML = dict[state.sfgInspKey] || dict.ct_int;
    typesetMath(el);
  }

  function updateBlockViewer() {
    const res = Diagrams.renderBuildingBlock(state.selectedBlock, state.polarity, state.phase);
    document.getElementById('blockSvgContainer').innerHTML = res.svg;
    document.getElementById('blockInfoTitle').textContent = res.title;
    const body = document.getElementById('blockInfoBody');
    body.innerHTML = res.info;
    typesetMath(body);
  }

  // ADC Taxonomy Switcher (Non-Nyquist vs. Nyquist-Rate)
  document.querySelectorAll('.adc-type-btn[data-adc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.adc-type-btn[data-adc]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.adcType = btn.dataset.adc;
      if (state.adcType !== 'sdm') loadNonSDMDefaults(state.adcType);
      updateAll();
    });
  });

  // Non-SDM parameter bindings (bidirectional sync with custom architecture structs)
  document.getElementById('nyqBits').addEventListener('input', (e) => {
    const N = +e.target.value;
    state.nyq.bits = N;
    const type = state.adcType;
    const st = getStruct(type);
    if (type === 'pipeline') {
      const back = N <= 5 ? 2 : (N >= 14 ? 4 : 3);
      let rem = Math.max(2, N - back);
      const stages = [];
      // Fill 2..7 stages with 1.5b, then upgrade front stages to 2.5b/3.5b if rem > 7
      const nSt = Math.min(7, rem);
      for (let i = 0; i < nSt; i++) stages.push(1.5);
      let extra = rem - nSt;
      for (let i = 0; i < stages.length && extra > 0; i++) {
        const add = Math.min(2, extra);
        stages[i] += add;
        extra -= add;
      }
      st.backendBits = back;
      st.stages = stages;
    } else if (type === 'twostep') {
      const ov = st.overlap || 1;
      const total = N + ov;
      st.coarseBits = Math.max(3, Math.min(7, Math.floor(total / 2)));
      st.fineBits = Math.max(3, Math.min(8, total - st.coarseBits));
    } else if (type === 'nssar') {
      st.sarBits = N;
    }
    updateAll();
  });
  const readNyqFs = () => {
    const val = Math.max(0.1, +document.getElementById('nyqFsVal').value || 10);
    const unit = +document.getElementById('nyqFsUnit').value || 1e6;
    state.nyq.fs = val * unit;
    updateAll();
  };
  document.getElementById('nyqFsVal').addEventListener('input', readNyqFs);
  document.getElementById('nyqFsVal').addEventListener('change', readNyqFs);
  document.getElementById('nyqFsUnit').addEventListener('change', readNyqFs);
  document.getElementById('nyqOsr').addEventListener('input', (e) => { state.nyq.osr = Math.pow(2, +e.target.value); updateAll(); });
  document.getElementById('nyqMis').addEventListener('input', (e) => { state.nyq.misPct = +e.target.value; updateAll(); });
  document.getElementById('nyqNoise').addEventListener('input', (e) => { state.nyq.noiseV = (+e.target.value) * 1e-6; updateAll(); });

  // ==================== EVENT BINDINGS ====================
  document.getElementById('domainCtrl').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#domainCtrl button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.domain = btn.dataset.val;
      updateAll(true);
    });
  });
  document.getElementById('polarityCtrl').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#polarityCtrl button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.polarity = btn.dataset.val;
      updateAll();
    });
  });

  // Simulink-style Modular Builder Controls
  document.getElementById('addCTBtn').addEventListener('click', () => {
    if (state.order < 5) {
      state.bandType = 'lp';
      document.getElementById('bandType').value = 'lp';
      state.order += 1;
      document.getElementById('orderSlider').value = state.order;
      state.stages.push({ type: 'ct', k: 0.5, c: 1.0 });
      updateAll();
    }
  });
  document.getElementById('addDTBtn').addEventListener('click', () => {
    if (state.order < 5) {
      state.bandType = 'lp';
      document.getElementById('bandType').value = 'lp';
      state.order += 1;
      document.getElementById('orderSlider').value = state.order;
      state.stages.push({ type: 'dt', k: 0.25, c: 1.5 });
      updateAll();
    }
  });
  document.getElementById('removeStageBtn').addEventListener('click', () => {
    if (state.order > 1) {
      state.order -= 1;
      document.getElementById('orderSlider').value = state.order;
      state.stages.pop();
      updateAll();
    }
  });
  document.getElementById('bitQuickBar').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.bits = +btn.dataset.b;
      document.getElementById('bitsSlider').value = state.bits;
      updateAll();
    });
  });
  document.getElementById('autoSynthBtn').addEventListener('click', () => {
    state.manualMode = false;
    updateAll();
  });

  // Mobile quick-action buttons (open target section, blur immediately so button color resets on touch)
  let mobileActiveTarget = null;
  const openMobileSection = (btn, targetId) => {
    const sb = document.getElementById('sidebar');
    if (sb.classList.contains('open') && mobileActiveTarget === targetId) {
      sb.classList.remove('open');
      mobileActiveTarget = null;
    } else {
      sb.classList.add('open');
      mobileActiveTarget = targetId;
      const el = document.getElementById(targetId);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    btn.blur();
  };
  const mAdcBtn = document.getElementById('mobileAdcBtn');
  if (mAdcBtn) mAdcBtn.addEventListener('click', () => openMobileSection(mAdcBtn, 'adcTaxonomyCard'));
  const mParamsBtn = document.getElementById('mobileParamsBtn');
  if (mParamsBtn) mParamsBtn.addEventListener('click', () => openMobileSection(mParamsBtn, 'paramCard'));
  const mSimBtn = document.getElementById('mobileSimBtn');
  if (mSimBtn) {
    mSimBtn.addEventListener('click', () => {
      document.getElementById('sidebar').classList.remove('open');
      mobileActiveTarget = null;
      updateAll();
      const simEl = document.getElementById('sec-sim');
      if (simEl) simEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      mSimBtn.blur();
    });
  }

  document.getElementById('langSelect').addEventListener('change', (e) => {
    state.lang = e.target.value;
    localStorage.setItem('adc_studio_lang_v2', state.lang);
    applyLanguage();
    updateAll();
  });
  document.getElementById('themeToggle').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('adc_studio_theme_v2', state.theme);
    applyTheme();
  });

  document.getElementById('bandType').addEventListener('change', (e) => { state.bandType = e.target.value; updateAll(); });
  document.getElementById('topoType').addEventListener('change', (e) => { state.topoType = e.target.value; updateAll(); });
  document.getElementById('orderSlider').addEventListener('input', (e) => { state.order = +e.target.value; updateAll(); });
  document.getElementById('osrSlider').addEventListener('input', (e) => { state.osr = Math.pow(2, +e.target.value); updateAll(); });
  document.getElementById('bitsSlider').addEventListener('input', (e) => { state.bits = +e.target.value; updateAll(); });
  document.getElementById('hinfSlider').addEventListener('input', (e) => { state.hinf = +e.target.value; updateAll(); });
  document.getElementById('eldSlider').addEventListener('input', (e) => { state.eld = +e.target.value; updateAll(); });
  document.getElementById('optZeroChk').addEventListener('change', (e) => { state.optZero = e.target.checked; updateAll(); });
  document.getElementById('dwaChk').addEventListener('change', (e) => { state.dwa = e.target.checked; updateAll(); });

  function readBW() {
    state.bwHz = Math.max(0.1, +document.getElementById('bwInput').value || 10) * (+document.getElementById('bwUnit').value);
    updateAll();
  }
  document.getElementById('bwInput').addEventListener('input', readBW);
  document.getElementById('bwInput').addEventListener('change', readBW);
  document.getElementById('bwUnit').addEventListener('change', readBW);
  document.getElementById('rerunSimBtn').addEventListener('click', updateAll);
  const runAndScrollSim = () => {
    updateAll();
    const simEl = document.getElementById('sec-sim');
    if (simEl) simEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  document.getElementById('sidebarSimBtn').addEventListener('click', runAndScrollSim);
  document.getElementById('builderSimBtn').addEventListener('click', runAndScrollSim);
  document.getElementById('runDRTestBtn').addEventListener('click', () => { updateAll(); });
  document.getElementById('exportCsvBtn').addEventListener('click', exportMetricsCSV);

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    });
  });

  document.getElementById('blockSelector').addEventListener('change', (e) => {
    state.selectedBlock = e.target.value;
    updateBlockViewer();
  });
  document.getElementById('phaseToggleBtn').addEventListener('click', () => {
    state.phase = state.phase === 'phi1' ? 'phi2' : 'phi1';
    document.getElementById('phaseToggleBtn').textContent = state.phase === 'phi1' ? t('phi1Btn') : t('phi2Btn');
    updateBlockViewer();
  });

  document.querySelectorAll('.preset-bar .preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.preset-bar .preset-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const p = PRESETS[btn.dataset.preset];
      state.manualMode = false;
      Object.assign(state, {
        domain: p.domain, polarity: p.polarity, bandType: p.bandType, topoType: p.topoType,
        order: p.order, osr: p.osr, bits: p.bits, hinf: p.hinf, eld: p.eld,
        bwHz: p.bwVal * p.bwUnit, optZero: p.optZero, dwa: p.dwa,
      });
      document.querySelectorAll('#domainCtrl button').forEach((b) => b.classList.toggle('active', b.dataset.val === p.domain));
      document.querySelectorAll('#polarityCtrl button').forEach((b) => b.classList.toggle('active', b.dataset.val === p.polarity));
      document.getElementById('bandType').value = p.bandType;
      document.getElementById('topoType').value = p.topoType;
      document.getElementById('orderSlider').value = p.order;
      document.getElementById('osrSlider').value = Math.round(Math.log2(p.osr));
      document.getElementById('bitsSlider').value = p.bits;
      document.getElementById('hinfSlider').value = p.hinf;
      document.getElementById('eldSlider').value = p.eld;
      document.getElementById('bwInput').value = p.bwVal;
      document.getElementById('bwUnit').value = String(p.bwUnit);
      document.getElementById('optZeroChk').checked = p.optZero;
      document.getElementById('dwaChk').checked = p.dwa;
      updateAll(true);
    });
  });

  // Interactive Animation Stage Controls
  const animPlayBtn = document.getElementById('animPlayBtn');
  if (animPlayBtn) {
    animPlayBtn.addEventListener('click', () => {
      if (!window.AnimEngine) return;
      const next = !AnimEngine.isRunning();
      AnimEngine.setRunning(next);
      animPlayBtn.textContent = next ? t('btnAnimPause') : t('btnAnimPlay');
      animPlayBtn.blur();
    });
  }
  const animStepBtn = document.getElementById('animStepBtn');
  if (animStepBtn) {
    animStepBtn.addEventListener('click', () => {
      if (!window.AnimEngine) return;
      AnimEngine.stepOnce();
      if (animPlayBtn) animPlayBtn.textContent = t('btnAnimPlay');
      animStepBtn.blur();
    });
  }
  const animResetBtn = document.getElementById('animResetBtn');
  if (animResetBtn) {
    animResetBtn.addEventListener('click', () => {
      if (window.AnimEngine) AnimEngine.reset();
      animResetBtn.blur();
    });
  }
  const animSpeedSel = document.getElementById('animSpeedSel');
  if (animSpeedSel) {
    animSpeedSel.addEventListener('change', (e) => {
      if (window.AnimEngine) AnimEngine.setSpeed(+e.target.value || 1);
    });
  }
  const animInputMode = document.getElementById('animInputMode');
  const animVinWrap = document.getElementById('animVinWrap');
  if (animInputMode) {
    animInputMode.addEventListener('change', (e) => {
      const m = e.target.value;
      if (animVinWrap) animVinWrap.style.display = m === 'manual' ? 'inline-flex' : 'none';
      if (window.AnimEngine) AnimEngine.setControl('inputMode', m);
    });
  }
  const animVinSlider = document.getElementById('animVinSlider');
  if (animVinSlider) {
    animVinSlider.addEventListener('input', (e) => {
      const v = +e.target.value;
      const lbl = document.getElementById('animVinVal');
      if (lbl) lbl.textContent = `${v >= 0 ? '+' : ''}${v.toFixed(2)} V`;
      if (window.AnimEngine) AnimEngine.setControl('manualVin', v);
    });
  }
  const animDigFilter = document.getElementById('animDigFilter');
  if (animDigFilter) {
    animDigFilter.addEventListener('change', (e) => {
      if (window.AnimEngine) AnimEngine.setControl('digFilter', e.target.value);
    });
  }

  window.addEventListener('resize', updateViewportBadge);
  window.addEventListener('orientationchange', updateViewportBadge);
  window.addEventListener('DOMContentLoaded', () => {
    document.getElementById('langSelect').value = state.lang;
    applyTheme();
    applyLanguage();
    updateViewportBadge();
    if (window.AnimEngine) AnimEngine.init('animCanvas');
    updateAll(true);
    typesetMath(document.body);
  });
})();
