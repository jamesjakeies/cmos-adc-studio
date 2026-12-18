/**
 * Multi-ADC Behavioral Engine, Custom Structure Builder & IEEE SVG Renderer
 * Covers:
 *   [Nyquist-Rate ADCs]     : SAR, Flash, Pipeline (editable multi-stage), Two-Step, Dual-Slope
 *   [Non-Nyquist ADCs]      : Incremental Sigma-Delta (IADC), Noise-Shaping SAR (NS-SAR)
 *                             (Full Sigma-Delta is handled by DSPEngine + Diagrams)
 */
const MultiADCEngine = (() => {
  const CATALOG = {
    sdm:      { group: 'non_nyquist', name: 'Sigma-Delta ADC (ΣΔ)',      nameZh: 'Sigma-Delta ADC (ΣΔ)',       bits: 3,  fs: 1.28e6, osr: 64,  misPct: 0.4,  noiseV: 1e-4,   speed: 'Low–High',   res: '14–22 bit' },
    iadc:     { group: 'non_nyquist', name: 'Incremental ΣΔ (IADC)',     nameZh: 'Incremental ΣΔ (增量型)',    bits: 16, fs: 1.0e6,  osr: 128, misPct: 0.1,  noiseV: 3e-5,   speed: 'Low',        res: '14–20 bit' },
    nssar:    { group: 'non_nyquist', name: 'Noise-Shaping SAR (NS-SAR)',nameZh: 'Noise-Shaping SAR (NS-SAR)', bits: 10, fs: 20e6,   osr: 16,  misPct: 0.2,  noiseV: 8e-5,   speed: 'Med–High',   res: '12–16 bit' },
    sar:      { group: 'nyquist',     name: 'SAR ADC',                   nameZh: 'SAR ADC (逐次逼近型)',       bits: 12, fs: 10e6,   osr: 1,   misPct: 0.25, noiseV: 1.5e-4, speed: 'Low–Med',    res: '8–14 bit' },
    flash:    { group: 'nyquist',     name: 'Flash ADC',                 nameZh: 'Flash ADC (全并行闪烁型)',   bits: 6,  fs: 2.0e9,  osr: 1,   misPct: 0.8,  noiseV: 1.5e-3, speed: 'Ultra-High', res: '4–8 bit' },
    pipeline: { group: 'nyquist',     name: 'Pipeline ADC',              nameZh: 'Pipeline ADC (流水线型)',    bits: 12, fs: 200e6,  osr: 1,   misPct: 0.3,  noiseV: 2.0e-4, speed: 'High',       res: '10–14 bit' },
    twostep:  { group: 'nyquist',     name: 'Two-Step ADC',              nameZh: 'Two-Step ADC (两步型)',      bits: 10, fs: 80e6,   osr: 1,   misPct: 0.4,  noiseV: 3.0e-4, speed: 'Med–High',   res: '8–12 bit' },
    dualslope:{ group: 'nyquist',     name: 'Dual-Slope ADC',            nameZh: 'Dual-Slope ADC (双斜率积分)',bits: 14, fs: 10e3,   osr: 1,   misPct: 0.05, noiseV: 4.0e-5, speed: 'Ultra-Low',  res: '12–18 bit' },
  };

  function getDisplayName(type, lang = 'en') {
    const m = CATALOG[type];
    if (!m) return type;
    return lang === 'zh' ? (m.nameZh || m.name) : m.name;
  }

  function getDefaultStruct(type) {
    switch (type) {
      case 'sar':
        return { dacTopo: 'split', switchScheme: 'monotonic', redundancy: 1, polarity: 'diff' };
      case 'flash':
        return { interp: 2, folding: 1, encoder: 'wallace', preamp: 'avg' };
      case 'pipeline':
        return { stages: [1.5, 1.5, 1.5, 1.5], backendBits: 3, digCorr: true, stageScaling: 'tapered' };
      case 'twostep':
        return { coarseBits: 5, fineBits: 6, overlap: 1, fineArch: 'flash', resAmp: 'active' };
      case 'dualslope':
        return { slopeMode: 'dual', mainsRej: '50hz', autoZero: true };
      case 'iadc':
        return { iadcOrder: 2, iadcDomain: 'dt', iadcBits: 1, decimFilter: 'coi' };
      case 'nssar':
        return { nsOrder: 2, nsFilter: 'passive', sarBits: 10, cdacDem: true };
      default:
        return {};
    }
  }

  function getEffectiveBits(type, params) {
    const st = params.struct || getDefaultStruct(type);
    if (type === 'pipeline') {
      const stageBits = (st.stages || [1.5, 1.5, 1.5, 1.5]).reduce((acc, b) => acc + Math.max(1, Math.floor(b)), 0);
      return Math.min(18, stageBits + (st.backendBits || 3));
    }
    if (type === 'twostep') {
      return Math.max(4, Math.min(16, (st.coarseBits || 5) + (st.fineBits || 6) - (st.overlap || 1)));
    }
    if (type === 'nssar') {
      return st.sarBits || params.bits || 10;
    }
    return Math.max(3, Math.min(18, Math.round(params.bits)));
  }

  function fft(re, im) {
    const N = re.length;
    for (let i = 1, j = 0; i < N; i++) {
      let bit = N >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= N; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wlenRe = Math.cos(ang), wlenIm = Math.sin(ang);
      for (let i = 0; i < N; i += len) {
        let wRe = 1, wIm = 0;
        for (let j = 0; j < len / 2; j++) {
          const uRe = re[i + j], uIm = im[i + j];
          const vRe = re[i + j + len / 2] * wRe - im[i + j + len / 2] * wIm;
          const vIm = re[i + j + len / 2] * wIm + im[i + j + len / 2] * wRe;
          re[i + j] = uRe + vRe; im[i + j] = uIm + vIm;
          re[i + j + len / 2] = uRe - vRe; im[i + j + len / 2] = uIm - vIm;
          const nwRe = wRe * wlenRe - wIm * wlenIm;
          wIm = wRe * wlenIm + wIm * wlenRe; wRe = nwRe;
        }
      }
    }
  }

  function gaussRand(seedRef) {
    seedRef.s = (seedRef.s * 1664525 + 1013904223) >>> 0;
    const u1 = Math.max(1e-9, seedRef.s / 4294967296);
    seedRef.s = (seedRef.s * 1664525 + 1013904223) >>> 0;
    const u2 = seedRef.s / 4294967296;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  function simulate(type, params, opts = {}) {
    const st = params.struct || getDefaultStruct(type);
    const N = opts.N || 4096;
    const B = getEffectiveBits(type, params);
    const osr = params.group === 'nyquist' ? 1 : Math.max(4, Math.round(params.osr || 16));
    const fs = params.fs;
    const bw = fs / (2 * osr);
    const amp = opts.amp !== undefined ? opts.amp : Math.pow(10, -0.5 / 20);
    const misSigma = (params.misPct || 0.2) / 100.0;
    const noiseRms = params.noiseV || 1e-4;

    const bwBins = Math.max(8, Math.floor(N / (2 * osr)));
    let finBin = params.group === 'nyquist' ? 197 : Math.max(5, Math.min(bwBins - 3, 13));
    if (finBin % 2 === 0) finBin += 1;

    const seed = { s: 1234567 };
    const levels = Math.pow(2, B);
    const lsb = 2.0 / levels;

    // SAR bit-weight mismatch scaled by topology, switching scheme, and redundancy
    const sarTopoScale = st.dacTopo === 'binary' ? 0.85 : (st.dacTopo === 'split' ? 1.0 : 1.45);
    const sarRedScale = st.redundancy === 2 ? 0.45 : (st.redundancy === 1 ? 0.68 : 1.0);
    const sarPolScale = st.polarity === 'diff' ? 0.72 : 1.2;
    const bitWeights = [];
    for (let b = 0; b < B; b++) {
      const idealW = Math.pow(2, B - 1 - b);
      const err = misSigma * sarTopoScale * sarRedScale * sarPolScale * (1 / Math.sqrt(Math.max(1, idealW / 4))) * Math.sin((b + 1) * 1.73);
      bitWeights.push(idealW * (1 + err));
    }
    const wSum = bitWeights.reduce((a, b) => a + b, 0);

    const y = new Float64Array(N);
    let e1 = 0, e2 = 0, e3 = 0;

    for (let n = 0; n < N; n++) {
      const uIdeal = amp * Math.sin((2 * Math.PI * finBin * n) / N);
      const effNoise = (type === 'dualslope' && st.autoZero) ? noiseRms * 0.7 : noiseRms;
      const uNoisy = uIdeal + effNoise * gaussRand(seed);

      if (type === 'nssar') {
        // 1st / 2nd / 3rd order Noise-Shaping SAR with Passive / Active / Dynamic Amp filter
        const ord = st.nsOrder || 2;
        const fGain = st.nsFilter === 'active' ? 1.0 : (st.nsFilter === 'dynamp' ? 0.94 : 0.82);
        let fb = 0;
        if (ord === 1) fb = 0.92 * fGain * e1;
        else if (ord === 2) fb = (1.65 * e1 - 0.72 * e2) * fGain;
        else fb = (2.15 * e1 - 1.55 * e2 + 0.40 * e3) * fGain;

        const v = uNoisy + fb;
        const clamped = Math.max(-1, Math.min(1 - lsb, v));
        const code = Math.max(0, Math.min(levels - 1, Math.floor((clamped + 1) / lsb)));
        const yq = -1 + (code + 0.5) * lsb;
        const demScale = st.cdacDem ? 0.15 : 1.0;
        const inl = misSigma * 0.08 * demScale * Math.sin(3 * Math.PI * yq);
        y[n] = yq + inl;
        e3 = e2; e2 = e1; e1 = yq - v;
      } else if (type === 'iadc') {
        const L = st.iadcOrder || 2;
        const qB = st.iadcBits || 1;
        const comb = L === 1 ? osr : (L === 2 ? (osr * (osr + 1)) / 2 : (osr * (osr + 1) * (osr + 2)) / 6);
        const filtBoost = st.decimFilter === 'optfir' ? 1.6 : (st.decimFilter === 'sinc' ? 1.15 : 1.0);
        const effBits = Math.min(22, Math.log2(Math.max(2, comb * Math.pow(2, qB - 1) * filtBoost)));
        const iLsb = 2.0 / Math.pow(2, effBits);
        const clamped = Math.max(-1, Math.min(1, uNoisy));
        const yq = Math.round(clamped / iLsb) * iLsb;
        const domScale = st.iadcDomain === 'ct' ? 1.3 : (st.iadcDomain === 'hybrid' ? 0.95 : 0.8);
        const inl = misSigma * 0.015 * domScale * (clamped * clamped * clamped);
        y[n] = yq + inl;
      } else if (type === 'sar') {
        let rem = Math.max(-1, Math.min(1, uNoisy));
        let code = 0;
        for (let b = 0; b < B; b++) {
          const bit = rem >= 0 ? 1 : 0;
          code = (code << 1) | bit;
          const stepW = (2.0 * bitWeights[b]) / wSum;
          rem += bit ? -0.5 * stepW : 0.5 * stepW;
        }
        const hd2 = st.polarity === 'se' ? misSigma * 0.05 * (uNoisy * uNoisy) : 0;
        y[n] = -1 + ((code + 0.5) * 2.0) / levels + hd2;
      } else if (type === 'flash') {
        const avgScale = st.preamp === 'avg' ? 0.55 : 1.15;
        const encScale = st.encoder === 'wallace' ? 0.75 : (st.encoder === 'fat' ? 0.9 : 1.25);
        const foldRipple = st.folding > 1 ? misSigma * 0.08 * Math.sin(st.folding * Math.PI * uNoisy) : 0;
        const bow = misSigma * 0.32 * avgScale * encScale * (uNoisy * uNoisy - 0.5) + foldRipple;
        const v = Math.max(-1, Math.min(1 - lsb, uNoisy + bow));
        const code = Math.max(0, Math.min(levels - 1, Math.floor((v + 1) / lsb)));
        y[n] = -1 + (code + 0.5) * lsb;
      } else if (type === 'pipeline') {
        const corrScale = st.digCorr ? 0.55 : 1.65;
        const avgStageB = (st.stages || [1.5]).reduce((a, b) => a + b, 0) / Math.max(1, (st.stages || [1.5]).length);
        const multiBitGain = avgStageB > 2.0 ? 0.78 : 1.0; // 2.5b/3.5b relaxes first-stage mismatch
        const hd3 = misSigma * 0.22 * corrScale * multiBitGain * 0.18 * Math.pow(uNoisy, 3);
        const v = Math.max(-1, Math.min(1 - lsb, uNoisy + hd3));
        const code = Math.max(0, Math.min(levels - 1, Math.floor((v + 1) / lsb)));
        y[n] = -1 + (code + 0.5) * lsb;
      } else if (type === 'twostep') {
        const ovScale = st.overlap >= 2 ? 0.5 : (st.overlap === 1 ? 0.72 : 1.45);
        const ampScale = st.resAmp === 'active' ? 0.8 : 1.35;
        const v = Math.max(-1, Math.min(1 - lsb, uNoisy + misSigma * 0.25 * ovScale * ampScale * Math.sin(4 * Math.PI * uNoisy) * 0.08));
        const code = Math.max(0, Math.min(levels - 1, Math.floor((v + 1) / lsb)));
        y[n] = -1 + (code + 0.5) * lsb;
      } else {
        // Dual-Slope / Quad-Slope / Multi-Slope
        const modeScale = st.slopeMode === 'quad' ? 0.55 : (st.slopeMode === 'multi' ? 0.85 : 1.0);
        const azOff = st.autoZero ? 0 : misSigma * 0.04;
        const v = Math.max(-1, Math.min(1 - lsb, uNoisy + azOff + misSigma * 0.02 * modeScale * Math.pow(uNoisy, 3)));
        const code = Math.max(0, Math.min(levels - 1, Math.floor((v + 1) / lsb)));
        y[n] = -1 + (code + 0.5) * lsb;
      }
    }

    const re = new Float64Array(N), im = new Float64Array(N);
    let winSum = 0;
    for (let i = 0; i < N; i++) {
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / N));
      re[i] = y[i] * w;
      winSum += w;
    }
    fft(re, im);

    const scale = winSum / 2;
    const psd = new Float64Array(N / 2 + 1);
    for (let i = 0; i <= N / 2; i++) psd[i] = 20 * Math.log10(Math.hypot(re[i], im[i]) / scale + 1e-13);

    const loBin = 3;
    const hiBin = params.group === 'nyquist' ? N / 2 - 2 : bwBins;
    const harmBins = new Set();
    for (let h = 2; h <= 5; h++) {
      let hb = (h * finBin) % N;
      if (hb > N / 2) hb = N - hb;
      if (hb >= loBin && hb <= hiBin) {
        for (let d = -1; d <= 1; d++) harmBins.add(hb + d);
      }
    }

    let pSig = 0, pNoiseTotal = 1e-18, pHarm = 1e-18, maxSpur = 1e-18, nNoiseBins = 0;
    for (let i = loBin; i <= hiBin; i++) {
      const m2 = (re[i] * re[i] + im[i] * im[i]) / (scale * scale);
      if (Math.abs(i - finBin) <= 2) pSig += m2;
      else {
        pNoiseTotal += m2;
        nNoiseBins++;
        if (m2 > maxSpur) maxSpur = m2;
        if (harmBins.has(i)) pHarm += m2;
      }
    }

    // Subtract expected in-band noise floor inside the 5 signal bins for unbiased SNR = 0 dB crossing
    const pNoisePerBin = pNoiseTotal / Math.max(1, nNoiseBins);
    const pSigUnbiased = Math.max(1e-18, pSig - 5 * pNoisePerBin);
    const pPure = Math.max(1e-18, pNoiseTotal - pHarm);
    const sndr = 10 * Math.log10(pSigUnbiased / pNoiseTotal);
    const snr = 10 * Math.log10(pSigUnbiased / pPure);
    const thd = 10 * Math.log10(pHarm / Math.max(1e-18, pSigUnbiased));
    const sfdr = 10 * Math.log10(pSigUnbiased / maxSpur);
    const enob = (sndr - 1.76) / 6.02;
    const nsd = -sndr - 10 * Math.log10(bw);

    let sqnrTheory = 6.02 * B + 1.76;
    if (type === 'nssar') {
      const L = st.nsOrder || 2;
      const pen = 10 * Math.log10(Math.pow(Math.PI, 2 * L) / (2 * L + 1));
      sqnrTheory = 6.02 * B + 1.76 + (20 * L + 10) * Math.log10(osr) - pen;
    } else if (type === 'iadc') {
      const L = st.iadcOrder || 2;
      const qB = st.iadcBits || 1;
      const comb = L === 1 ? osr : (L === 2 ? (osr * (osr + 1)) / 2 : (osr * (osr + 1) * (osr + 2)) / 6);
      sqnrTheory = 6.02 * Math.log2(Math.max(2, comb * Math.pow(2, qB - 1))) + 1.76;
    }

    return {
      psd, finBin, loBin, hiBin, bw, fs, osr, effBits: B,
      sqnr: sndr, sndr, snr, thd, sfdr, enob, nsd, iaaf: (type === 'iadc' && st.iadcDomain !== 'dt') ? 38.0 : 0,
      sqnrTheory, unstable: false, N,
    };
  }

  // Unified IEEE Std 1241 Dynamic Range (DR) & MSA Sweep:
  // Ensures 1:1 extrapolated DR and measured SNR = 0 dB crossing are strictly consistent.
  function runDRSweep(type, params) {
    // 1. Probe at -20 dBFS (always in linear region for 4-bit Flash through 18-bit IADC)
    const probe = simulate(type, params, { N: 2048, amp: Math.pow(10, -20 / 20) });
    const estDR = Number.isFinite(probe.sndr) ? Math.max(20, Math.min(150, probe.sndr + 20)) : 70;
    const minSweep = -Math.ceil((estDR + 8) / 10) * 10;

    const baseAmps = [-80, -60, -40, -20, -12, -6, -3, -1.5, -0.5, -0.1];
    const lowAmps = [];
    for (let d = minSweep; d < -80; d += 20) lowAmps.push(d);
    const ampSet = new Set([...lowAmps, -Number(estDR.toFixed(1)), ...baseAmps]);
    const ampsDB = Array.from(ampSet).filter((v) => v >= minSweep - 5).sort((a, b) => a - b);

    const points = [];
    let peakSNDR = -999, msaDB = minSweep;
    for (const dB of ampsDB) {
      const a = Math.pow(10, dB / 20);
      const r = simulate(type, params, { N: 2048, amp: a });
      points.push({ ampDB: dB, sndr: r.sndr, unstable: false });
      if (r.sndr > peakSNDR) { peakSNDR = r.sndr; msaDB = dB; }
    }

    // 2. Unified DR: exact measured 0 dB crossing via linear interpolation
    let drCross = null;
    for (let i = 1; i < points.length; i++) {
      const p0 = points[i - 1], p1 = points[i];
      if (p0.sndr <= 0 && p1.sndr >= 0 && p1.sndr > p0.sndr) {
        const frac = (0 - p0.sndr) / (p1.sndr - p0.sndr);
        drCross = -(p0.ampDB + frac * (p1.ampDB - p0.ampDB));
        break;
      }
    }
    let bestLin = null, bestDist = 1e9;
    for (const pt of points) {
      if (pt.ampDB <= -12 && Math.abs(pt.sndr - 25) < bestDist) {
        bestDist = Math.abs(pt.sndr - 25);
        bestLin = pt;
      }
    }
    const drLin = bestLin ? (bestLin.sndr - bestLin.ampDB) : peakSNDR + 1;
    const dr = drCross !== null ? drCross : drLin;

    return { points, dr, minAmp0dB: -dr, peakSNDR, peakENOB: (peakSNDR - 1.76) / 6.02, msaDB };
  }

  function renderDiagram(type, params) {
    const st = params.struct || getDefaultStruct(type);
    const B = getEffectiveBits(type, params);
    const W = 840, H = 315;
    const defs = `<defs>
      <marker id="mArr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#0f172a"/>
      </marker>
      <marker id="mBlue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#1d4ed8"/>
      </marker>
      <marker id="mRed" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#dc2626"/>
      </marker>
    </defs>`;
    let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${defs}`;
    svg += `<rect x="4" y="4" width="${W - 8}" height="${H - 8}" rx="10" fill="#f8fbff" stroke="#cbd5e1" stroke-width="1"/>`;

    const box = (x, y, w, h, t1, t2, fc = '#fff', ec = '#1d4ed8', tc = '#0f172a') =>
      `<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fc}" stroke="${ec}" stroke-width="2"/>
       <text x="${x + w / 2}" y="${y + (t2 ? h / 2 - 5 : h / 2 + 5)}" text-anchor="middle" font-size="11.5" font-weight="800" fill="${tc}">${t1}</text>
       ${t2 ? `<text x="${x + w / 2}" y="${y + h / 2 + 12}" text-anchor="middle" font-size="10" font-weight="600" fill="${ec}">${t2}</text>` : ''}</g>`;

    if (type === 'sar') {
      const dacName = st.dacTopo === 'split' ? 'Split-Cap Bridge CDAC' : (st.dacTopo === 'c2c' ? 'C-2C Ladder CDAC' : 'Binary-Weighted CDAC');
      const swName = st.switchScheme === 'monotonic' ? 'Monotonic (Vcm)' : (st.switchScheme === 'mcs' ? 'MCS Switching' : 'Conventional');
      const pol = st.polarity === 'diff' ? 'Fully Diff' : 'Single-Ended';
      svg += `<text x="420" y="28" text-anchor="middle" font-size="13" font-weight="800" fill="#1d4ed8">Nyquist-Rate ${B}-bit SAR ADC (${dacName} • ${swName} • ${pol})</text>`;
      svg += `<text x="38" y="128" font-size="12.5" font-weight="800">${st.polarity === 'diff' ? 'Vin±' : 'Vin'}</text>`;
      svg += `<line x1="72" y1="124" x2="118" y2="124" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(122, 92, 108, 64, 'Bootstrapped', `${pol} S/H`, '#fffbeb', '#d97706');
      svg += `<line x1="230" y1="124" x2="274" y2="124" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(278, 82, 168, 84, `${B}-bit ${dacName.split(' ')[0]} CDAC`, st.dacTopo === 'split' ? 'MSB + C_bridge + LSB' : (st.dacTopo === 'c2c' ? 'Unit C + 2C Array' : '2^(N-1)C .. 2C, C'), '#eff6ff', '#1d4ed8');
      svg += `<line x1="446" y1="124" x2="498" y2="124" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += `<polygon points="502,90 502,158 570,124" fill="#ecfdf5" stroke="#059669" stroke-width="2.2"/>`;
      svg += `<text x="524" y="128" font-size="11" font-weight="800" fill="#059669">CMP</text>`;
      svg += `<line x1="570" y1="124" x2="622" y2="124" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(626, 90, 142, 68, `${B}-bit SAR FSM`, st.redundancy > 0 ? `+${st.redundancy}b Sub-Radix Red.` : 'No Redundancy', '#1d4ed8', '#1e40af', '#fff');
      svg += `<line x1="768" y1="124" x2="808" y2="124" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += `<text x="790" y="110" font-size="11.5" font-weight="800">D[${B - 1}:0]</text>`;
      svg += `<polyline points="697,158 697,238 362,238 362,168" fill="none" stroke="#dc2626" stroke-width="2" marker-end="url(#mRed)"/>`;
      svg += box(435, 220, 195, 36, `${swName} Switch Driver`, st.redundancy > 0 ? 'Digital Error Weight Cal.' : 'Vref+ / Vcm / Vref−', '#fef2f2', '#dc2626', '#b91c1c');
    } else if (type === 'flash') {
      const nTotal = Math.pow(2, B) - 1;
      const nPre = Math.max(2, Math.ceil(nTotal / ((st.interp || 1) * (st.folding || 1))));
      const encLbl = st.encoder === 'wallace' ? 'Wallace Tree' : (st.encoder === 'fat' ? 'FAT Tree' : 'ROM Encoder');
      svg += `<text x="420" y="28" text-anchor="middle" font-size="13" font-weight="800" fill="#1d4ed8">Nyquist ${B}-bit Flash (${st.folding}× Folding • ${st.interp}× Interp. • ${nPre} Pre-Amps / ${nTotal} Comp.)</text>`;
      svg += `<text x="32" y="158" font-size="12.5" font-weight="800">Vin</text>`;
      svg += `<line x1="60" y1="154" x2="98" y2="154" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(102, 66, 118, 176, 'Ref Ladder', `${Math.pow(2, B)}× R_unit`, '#fffbeb', '#d97706');
      svg += `<line x1="220" y1="154" x2="256" y2="154" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(260, 66, 148, 176, st.preamp === 'avg' ? 'Pre-Amp + Avg' : 'Dynamic Latch', `${st.folding}× Fold / ${st.interp}× Interp`, '#ecfdf5', '#059669');
      svg += `<line x1="408" y1="154" x2="444" y2="154" stroke="#1d4ed8" stroke-width="2" marker-end="url(#mBlue)"/>`;
      svg += box(448, 66, 126, 176, `${nTotal} Latches`, 'Thermometer Code', '#eff6ff', '#1d4ed8');
      svg += `<line x1="574" y1="154" x2="610" y2="154" stroke="#1d4ed8" stroke-width="2" marker-end="url(#mBlue)"/>`;
      svg += box(614, 66, 148, 176, encLbl, `Bubble Corr. → ${B}b`, '#1d4ed8', '#1e40af', '#fff');
      svg += `<line x1="762" y1="154" x2="805" y2="154" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += `<text x="795" y="140" font-size="11.5" font-weight="800">D[${B - 1}:0]</text>`;
    } else if (type === 'pipeline') {
      const stages = st.stages || [1.5, 1.5, 1.5, 1.5];
      const nSt = stages.length;
      const totalBlocks = nSt + 1;
      const availW = 735;
      const gap = Math.max(12, Math.min(26, Math.floor(110 / totalBlocks)));
      const bw = Math.min(130, Math.floor((availW - gap * (totalBlocks - 1)) / totalBlocks));
      const startX = 72;
      svg += `<text x="420" y="28" text-anchor="middle" font-size="13" font-weight="800" fill="#1d4ed8">Nyquist ${B}-bit Pipeline (${nSt} Stages + ${st.backendBits}b Backend • Dig. Corr: ${st.digCorr ? 'ON' : 'OFF'} • ${st.stageScaling})</text>`;
      svg += `<text x="26" y="138" font-size="12" font-weight="800">Vin</text>`;
      svg += `<line x1="50" y1="134" x2="${startX - 2}" y2="134" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      for (let i = 0; i < totalBlocks; i++) {
        const x = startX + i * (bw + gap);
        const isLast = i === nSt;
        const sb = isLast ? st.backendBits : stages[i];
        const gain = isLast ? '' : `${Math.pow(2, Math.floor(sb))}× Amp`;
        svg += box(x, 96, bw, 76, isLast ? 'Backend' : `Stg ${i + 1}`, isLast ? `${sb}b Flash` : `${sb}b • ${gain}`, isLast ? '#eff6ff' : '#ecfdf5', isLast ? '#1d4ed8' : '#059669');
        if (!isLast) svg += `<line x1="${x + bw}" y1="134" x2="${x + bw + gap - 2}" y2="134" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
        svg += `<line x1="${x + bw / 2}" y1="172" x2="${x + bw / 2}" y2="222" stroke="#1d4ed8" stroke-width="1.8" marker-end="url(#mBlue)"/>`;
      }
      svg += box(120, 226, 600, 48, `Digital Delay Alignment ${st.digCorr ? '& Redundancy Error Correction' : '(Raw Direct Combine)'}`, `Effective Output: ${B}-bit D[${B - 1}:0]`, '#1d4ed8', '#1e40af', '#fff');
    } else if (type === 'twostep') {
      const n1 = st.coarseBits || 5, n2 = st.fineBits || 6, ov = st.overlap || 1;
      const gainPow = Math.max(1, n1 - ov);
      const fineLbl = st.fineArch === 'sar' ? `Fine SAR (${n2}b)` : `Fine Flash (${n2}b)`;
      svg += `<text x="420" y="28" text-anchor="middle" font-size="13" font-weight="800" fill="#1d4ed8">Nyquist ${B}-bit Two-Step (${n1}b Coarse + ${n2}b ${st.fineArch.toUpperCase()} Fine − ${ov}b Overlap)</text>`;
      svg += `<text x="28" y="134" font-size="12" font-weight="800">Vin</text>`;
      svg += `<line x1="52" y1="130" x2="88" y2="130" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(92, 102, 82, 56, 'S/H', 'Track/Hold', '#fffbeb', '#d97706');
      svg += `<polyline points="210,130 210,74 256,74" fill="none" stroke="#1d4ed8" stroke-width="1.8" marker-end="url(#mBlue)"/>`;
      svg += box(260, 50, 134, 48, `Coarse Flash (${n1}b)`, `${Math.pow(2, n1) - 1} Comp.`, '#eff6ff', '#1d4ed8');
      svg += `<line x1="327" y1="98" x2="327" y2="148" stroke="#dc2626" stroke-width="1.8" marker-end="url(#mRed)"/>`;
      svg += box(260, 152, 134, 46, `${n1}-bit Sub-DAC`, 'Reconstruct', '#fef2f2', '#dc2626', '#b91c1c');
      svg += `<circle cx="434" cy="130" r="15" fill="#fff" stroke="#1d4ed8" stroke-width="2"/><text x="434" y="135" text-anchor="middle" font-size="16" font-weight="800" fill="#1d4ed8">−</text>`;
      svg += `<line x1="174" y1="130" x2="417" y2="130" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += `<polyline points="394,175 434,175 434,147" fill="none" stroke="#dc2626" stroke-width="1.8" marker-end="url(#mRed)"/>`;
      svg += `<line x1="449" y1="130" x2="486" y2="130" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(490, 102, 118, 56, st.resAmp === 'active' ? 'Active Res. Amp' : 'Open-Loop Amp', `Gain 2^${gainPow}`, '#ecfdf5', '#059669');
      svg += `<line x1="608" y1="130" x2="644" y2="130" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(648, 102, 136, 56, fineLbl, st.fineArch === 'sar' ? 'Low-Power CDAC' : `${Math.pow(2, n2) - 1} Comp.`, '#eff6ff', '#1d4ed8');
      svg += box(250, 226, 534, 46, `Digital Combiner (${n1}b MSBs + ${n2}b LSBs, ${ov}-bit Overlap) → D[${B - 1}:0]`, '', '#1d4ed8', '#1e40af', '#fff');
    } else if (type === 'dualslope') {
      const mLbl = st.slopeMode === 'quad' ? 'Quad-Slope (4-Phase)' : (st.slopeMode === 'multi' ? 'Multi-Slope (Fast Run-Up)' : 'Dual-Slope (2-Phase)');
      const t1Txt = st.mainsRej === '60hz' ? 'T1 = 16.67ms (60Hz)' : (st.mainsRej === 'both' ? 'T1 = 100ms (50+60Hz)' : 'T1 = 20ms (50Hz)');
      svg += `<text x="420" y="28" text-anchor="middle" font-size="13" font-weight="800" fill="#1d4ed8">Nyquist ${B}-bit ${mLbl} Integrating ADC (${t1Txt})</text>`;
      svg += box(54, 94, 146, 72, 'Input / Ref Mux', st.autoZero ? 'T0:AZ | T1:Vin | T2:−Vref' : 'T1:Vin | T2:−Vref', '#fffbeb', '#d97706');
      svg += `<line x1="200" y1="130" x2="250" y2="130" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(254, 94, 152, 72, 'Precision Integrator', st.autoZero ? '1/(sRC) + Auto-Zero Cap' : '1 / (s·R·C)', '#eff6ff', '#1d4ed8');
      svg += `<line x1="406" y1="130" x2="458" y2="130" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += `<polygon points="462,96 462,164 528,130" fill="#ecfdf5" stroke="#059669" stroke-width="2.2"/>`;
      svg += `<text x="486" y="134" font-size="10.5" font-weight="800" fill="#059669">0V</text>`;
      svg += `<line x1="528" y1="130" x2="580" y2="130" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(584, 94, 198, 72, `${B}-bit Counter & Logic`, st.slopeMode === 'multi' ? 'Coarse+Fine Slope Count' : 'Dout = (T2 / T1)·2^N', '#1d4ed8', '#1e40af', '#fff');
      svg += box(130, 212, 580, 52, `${mLbl} • Auto-Zero: ${st.autoZero ? 'ON (Offset Cancelled)' : 'OFF'}`, `Mains Rejection: ${t1Txt} (>60 dB Notch)`, '#ecfdf5', '#059669', '#065f46');
    } else if (type === 'iadc') {
      const L = st.iadcOrder || 2, qB = st.iadcBits || 1;
      const dom = (st.iadcDomain || 'dt').toUpperCase();
      const decLbl = st.decimFilter === 'optfir' ? 'Optimal FIR Decimator' : (st.decimFilter === 'sinc' ? `Sinc^${L} Filter` : `CoI^${L} Integrator Chain`);
      svg += `<text x="420" y="28" text-anchor="middle" font-size="13" font-weight="800" fill="#1d4ed8">Non-Nyquist L=${L} ${dom} Incremental ΣΔ (${qB}-bit, M=${params.osr}, ${decLbl})</text>`;
      const intW = L === 3 ? 105 : (L === 2 ? 132 : 175);
      let cx = 56;
      for (let i = 0; i < L; i++) {
        const isCT = st.iadcDomain === 'ct' || (st.iadcDomain === 'hybrid' && i === 0);
        svg += box(cx, 96, intW, 68, `${isCT ? 'CT' : 'DT'} Int ${i + 1}`, 'Resettable', isCT ? '#fffbeb' : '#ecfdf5', isCT ? '#d97706' : '#059669');
        svg += `<line x1="${cx + intW}" y1="130" x2="${cx + intW + 22}" y2="130" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
        cx += intW + 26;
      }
      svg += box(cx, 96, 118, 68, `${qB}-bit Quant`, '+ Feedback DAC', '#eff6ff', '#1d4ed8');
      svg += `<line x1="${cx + 118}" y1="130" x2="${cx + 146}" y2="130" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(cx + 150, 96, Math.max(150, 795 - (cx + 150)), 68, decLbl, `M = ${params.osr} Cycles`, '#1d4ed8', '#1e40af', '#fff');
      svg += `<polyline points="${cx + 59},164 ${cx + 59},234 110,234 110,166" fill="none" stroke="#dc2626" stroke-width="2" marker-end="url(#mRed)"/>`;
      svg += box(190, 218, 220, 34, `Periodic Reset Every M=${params.osr} Ts`, 'Zero-Latency Multiplexed Conversion', '#fef2f2', '#dc2626', '#b91c1c');
    } else {
      // NS-SAR
      const ord = st.nsOrder || 2;
      const fName = st.nsFilter === 'active' ? 'Active OTA CIFF' : (st.nsFilter === 'dynamp' ? 'Dynamic Amp EF' : 'Passive SC EF');
      svg += `<text x="420" y="28" text-anchor="middle" font-size="13" font-weight="800" fill="#1d4ed8">Non-Nyquist ${B}-bit ${ord}${ord === 1 ? 'st' : (ord === 2 ? 'nd' : 'rd')}-Order Noise-Shaping SAR (${fName} • OSR=${params.osr})</text>`;
      svg += box(58, 86, 214, 74, `${B}-bit CDAC + SAR Core`, st.cdacDem ? 'DWA / MES Mismatch Shaping' : 'Standard Binary CDAC', '#eff6ff', '#1d4ed8');
      svg += `<line x1="272" y1="123" x2="338" y2="123" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(342, 86, 178, 74, 'Residue Extraction', 'Vres = Vin − Vdac', '#fffbeb', '#d97706');
      svg += `<line x1="520" y1="123" x2="584" y2="123" stroke="#0f172a" stroke-width="2" marker-end="url(#mArr)"/>`;
      svg += box(588, 86, 190, 74, 'Decimation Filter', `OSR = ${params.osr} • ${ord * 20} dB/dec`, '#1d4ed8', '#1e40af', '#fff');
      svg += `<polyline points="431,160 431,236 165,236 165,162" fill="none" stroke="#059669" stroke-width="2.2" marker-end="url(#mBlue)"/>`;
      svg += box(198, 214, 216, 42, `${ord}-Order ${fName}`, `NTF(z) = (1 − z⁻¹)^${ord} / D(z)`, '#ecfdf5', '#059669', '#065f46');
    }

    svg += `</svg>`;
    return svg;
  }

  function getMathHTML(type, params, sim, lang = 'zh') {
    const isZh = lang === 'zh';
    const st = params.struct || getDefaultStruct(type);
    const B = getEffectiveBits(type, params);
    let formulaHTML = '';
    if (type === 'sar') {
      formulaHTML = isZh
        ? `<h4>SAR ADC 核心数学原理 (${(st.dacTopo || 'split').toUpperCase()} • ${st.switchScheme || 'monotonic'})</h4>
        <p>采用 <strong>${st.polarity === 'diff' ? '全差分' : '单端'}</strong> 结构与 <strong>+${st.redundancy || 0}-bit</strong> 冗余位，在 $N=${B}$ 周期内执行二分搜索：</p>
        <p>$$\\mathrm{SQNR}_{\\text{ideal}} = 6.02N + 1.76 = ${(6.02 * B + 1.76).toFixed(1)}\\text{ dB}, \\qquad C_{\\text{total,split}} \\ll 2^N C_u$$</p>`
        : `<h4>SAR ADC Mathematical Principles (${(st.dacTopo || 'split').toUpperCase()} • ${st.switchScheme || 'monotonic'})</h4>
        <p>Uses <strong>${st.polarity === 'diff' ? 'Fully Differential' : 'Single-Ended'}</strong> signaling with <strong>+${st.redundancy || 0}-bit</strong> redundancy over $N=${B}$ binary-search cycles:</p>
        <p>$$\\mathrm{SQNR}_{\\text{ideal}} = 6.02N + 1.76 = ${(6.02 * B + 1.76).toFixed(1)}\\text{ dB}, \\qquad C_{\\text{total,split}} \\ll 2^N C_u$$</p>`;
    } else if (type === 'flash') {
      const nPre = Math.max(2, Math.ceil((Math.pow(2, B) - 1) / (st.folding * st.interp)));
      formulaHTML = isZh
        ? `<h4>Flash ADC 核心数学原理 (${st.folding}× Folding • ${st.interp}× Interp.)</h4>
        <p>原始并行比较器数为 $2^N - 1 = ${Math.pow(2, B) - 1}$，引入 ${st.folding}× 折叠与 ${st.interp}× 插值后前置放大器减至 <strong>${nPre}</strong> 个：</p>
        <p>$$N_{\\text{pre}} = \\frac{2^N - 1}{F \\cdot I}, \\qquad \\mathrm{SQNR}_{\\text{ideal}} = 6.02N + 1.76 = ${(6.02 * B + 1.76).toFixed(1)}\\text{ dB}$$</p>`
        : `<h4>Flash ADC Mathematical Principles (${st.folding}× Folding • ${st.interp}× Interp.)</h4>
        <p>Full parallel comparator count is $2^N - 1 = ${Math.pow(2, B) - 1}$; with ${st.folding}× folding and ${st.interp}× interpolation, pre-amps drop to <strong>${nPre}</strong>:</p>
        <p>$$N_{\\text{pre}} = \\frac{2^N - 1}{F \\cdot I}, \\qquad \\mathrm{SQNR}_{\\text{ideal}} = 6.02N + 1.76 = ${(6.02 * B + 1.76).toFixed(1)}\\text{ dB}$$</p>`;
    } else if (type === 'pipeline') {
      formulaHTML = isZh
        ? `<h4>Pipeline ADC 自定义流水级原理 (${(st.stages || []).length} 级 + ${st.backendBits}b Backend)</h4>
        <p>当前流水级序列：<code>[${(st.stages || []).join('b, ')}b] + ${st.backendBits}b</code>，总有效位数 $N = ${B}$ bit，数字冗余纠错：<strong>${st.digCorr ? '开启' : '关闭'}</strong>：</p>
        <p>$$V_{\\text{res},i} = 2^{B_i}\\,V_{\\text{in},i} - D_i V_{\\text{ref}}, \\qquad N_{\\text{eff}} = \\sum_{i=1}^{K} \\lfloor B_i \\rfloor + B_{\\text{back}} = ${B}\\text{ bit}$$</p>`
        : `<h4>Pipeline ADC Custom Stage Chain (${(st.stages || []).length} Stages + ${st.backendBits}b Backend)</h4>
        <p>Active stage chain: <code>[${(st.stages || []).join('b, ')}b] + ${st.backendBits}b</code>, effective resolution $N = ${B}$ bit, digital redundancy correction: <strong>${st.digCorr ? 'ON' : 'OFF'}</strong>:</p>
        <p>$$V_{\\text{res},i} = 2^{B_i}\\,V_{\\text{in},i} - D_i V_{\\text{ref}}, \\qquad N_{\\text{eff}} = \\sum_{i=1}^{K} \\lfloor B_i \\rfloor + B_{\\text{back}} = ${B}\\text{ bit}$$</p>`;
    } else if (type === 'twostep') {
      const nComp = (Math.pow(2, st.coarseBits) - 1) + (st.fineArch === 'flash' ? (Math.pow(2, st.fineBits) - 1) : 1);
      formulaHTML = isZh
        ? `<h4>Two-Step ADC (${st.coarseBits}b Coarse + ${st.fineBits}b ${(st.fineArch || 'flash').toUpperCase()} Fine)</h4>
        <p>粗细量化重叠 <strong>${st.overlap} bit</strong> 用于校正比较器失调，总分辨率 $N = N_1 + N_2 - N_{\\text{ov}} = ${B}$ bit：</p>
        <p>$$V_{\\text{res}} = 2^{N_1 - N_{\\text{ov}}}(V_{\\text{in}} - V_{\\text{DAC,coarse}}), \\qquad N_{\\text{comp}} = ${nComp}$$</p>`
        : `<h4>Two-Step ADC (${st.coarseBits}b Coarse + ${st.fineBits}b ${(st.fineArch || 'flash').toUpperCase()} Fine)</h4>
        <p>Uses <strong>${st.overlap}-bit</strong> overlap redundancy to cancel comparator offset, yielding $N = N_1 + N_2 - N_{\\text{ov}} = ${B}$ bit:</p>
        <p>$$V_{\\text{res}} = 2^{N_1 - N_{\\text{ov}}}(V_{\\text{in}} - V_{\\text{DAC,coarse}}), \\qquad N_{\\text{comp}} = ${nComp}$$</p>`;
    } else if (type === 'dualslope') {
      formulaHTML = isZh
        ? `<h4>Dual-Slope / ${(st.slopeMode || 'dual').toUpperCase()} 积分型 ADC 原理</h4>
        <p>自动调零：<strong>${st.autoZero ? '开启' : '关闭'}</strong>；积分周期 $T_1$ 对准工频（${st.mainsRej}）实现 $\\mathrm{sinc}(f T_1)$ 陷波：</p>
        <p>$$\\frac{V_{\\text{in}}}{R C} T_1 = \\frac{V_{\\text{ref}}}{R C} T_2 \\implies \\frac{V_{\\text{in}}}{V_{\\text{ref}}} = \\frac{T_2}{T_1}, \\qquad |H(f)| = \\left|\\frac{\\sin(\\pi f T_1)}{\\pi f T_1}\\right|$$</p>`
        : `<h4>Dual-Slope / ${(st.slopeMode || 'dual').toUpperCase()} Integrating ADC</h4>
        <p>Auto-Zero: <strong>${st.autoZero ? 'ON' : 'OFF'}</strong>; integration window $T_1$ (${st.mainsRej}) places a $\\mathrm{sinc}(f T_1)$ notch on mains hum:</p>
        <p>$$\\frac{V_{\\text{in}}}{R C} T_1 = \\frac{V_{\\text{ref}}}{R C} T_2 \\implies \\frac{V_{\\text{in}}}{V_{\\text{ref}}} = \\frac{T_2}{T_1}, \\qquad |H(f)| = \\left|\\frac{\\sin(\\pi f T_1)}{\\pi f T_1}\\right|$$</p>`;
    } else if (type === 'iadc') {
      formulaHTML = isZh
        ? `<h4>Incremental ΣΔ ADC ($L=${st.iadcOrder}$, ${(st.iadcDomain || 'dt').toUpperCase()}, ${st.iadcBits}-bit)</h4>
        <p>每 $M = ${params.osr}$ 周期复位，配合 <strong>${(st.decimFilter || 'coi').toUpperCase()}</strong> 抽取滤波器，理论有效位数随 $\\binom{M+L-1}{L}$ 增长：</p>
        <p>$$\\mathrm{ENOB}_{\\text{ideal}} \\approx \\log_2\\!\\left(\\binom{M+L-1}{L}\\cdot 2^{B-1}\\right), \\qquad \\mathrm{SQNR}_{\\text{theory}} \\approx ${sim.sqnrTheory.toFixed(1)}\\text{ dB}$$</p>`
        : `<h4>Incremental ΣΔ ADC ($L=${st.iadcOrder}$, ${(st.iadcDomain || 'dt').toUpperCase()}, ${st.iadcBits}-bit)</h4>
        <p>Resets every $M = ${params.osr}$ cycles with a <strong>${(st.decimFilter || 'coi').toUpperCase()}</strong> decimator; resolution scales with $\\binom{M+L-1}{L}$:</p>
        <p>$$\\mathrm{ENOB}_{\\text{ideal}} \\approx \\log_2\\!\\left(\\binom{M+L-1}{L}\\cdot 2^{B-1}\\right), \\qquad \\mathrm{SQNR}_{\\text{theory}} \\approx ${sim.sqnrTheory.toFixed(1)}\\text{ dB}$$</p>`;
    } else {
      formulaHTML = isZh
        ? `<h4>Noise-Shaping SAR ($L=${st.nsOrder}$, ${st.nsFilter}, ${B}-bit SAR)</h4>
        <p>将 ${B}-bit SAR 残差送入 <strong>${st.nsOrder} 阶</strong>环路滤波器实现 ${st.nsOrder * 20} dB/dec 噪声整形（CDAC DEM: <strong>${st.cdacDem ? 'ON' : 'OFF'}</strong>）：</p>
        <p>$$Y(z) = U(z) + \\mathrm{NTF}_{L=${st.nsOrder}}(z)\\,E_{\\text{SAR}}(z), \\qquad \\mathrm{SQNR}_{\\text{theory}} \\approx ${sim.sqnrTheory.toFixed(1)}\\text{ dB}$$</p>`
        : `<h4>Noise-Shaping SAR ($L=${st.nsOrder}$, ${st.nsFilter}, ${B}-bit SAR)</h4>
        <p>Feeds ${B}-bit SAR residue into a <strong>${st.nsOrder}-order</strong> loop filter for ${st.nsOrder * 20} dB/dec noise shaping (CDAC DEM: <strong>${st.cdacDem ? 'ON' : 'OFF'}</strong>):</p>
        <p>$$Y(z) = U(z) + \\mathrm{NTF}_{L=${st.nsOrder}}(z)\\,E_{\\text{SAR}}(z), \\qquad \\mathrm{SQNR}_{\\text{theory}} \\approx ${sim.sqnrTheory.toFixed(1)}\\text{ dB}$$</p>`;
    }
    const compTable = isZh
      ? `<h4>奈奎斯特 ADC vs. 非奈奎斯特 ADC 全架构对比表</h4>
        <table class="param-table">
          <thead><tr><th>分类</th><th>ADC 类型</th><th>典型精度</th><th>典型速度</th><th>核心优势</th></tr></thead>
          <tbody>
            <tr><td><strong>非奈奎斯特</strong></td><td>Sigma-Delta (ΣΔ)</td><td>14–22 bit</td><td>kHz–几十MHz</td><td>噪声整形、超高精度、CT抗混叠</td></tr>
            <tr><td><strong>非奈奎斯特</strong></td><td>Incremental ΣΔ</td><td>14–20 bit</td><td>Hz–kHz</td><td>无延迟多通道复用、极高直流精度</td></tr>
            <tr><td><strong>非奈奎斯特</strong></td><td>Noise-Shaping SAR</td><td>12–16 bit</td><td>MHz–几十MHz</td><td>低 OSR + SAR 低功耗超高 FoM</td></tr>
            <tr><td><strong>奈奎斯特</strong></td><td>SAR ADC</td><td>8–14 bit</td><td>kS/s–100MS/s</td><td>极低功耗、高度数字化、易缩放</td></tr>
            <tr><td><strong>奈奎斯特</strong></td><td>Flash ADC</td><td>4–8 bit</td><td>GS/s 级</td><td>单周期转换、最高速度</td></tr>
            <tr><td><strong>奈奎斯特</strong></td><td>Pipeline ADC</td><td>10–14 bit</td><td>10MS/s–1GS/s</td><td>高速高吞吐、1.5b/级冗余纠错</td></tr>
            <tr><td><strong>奈奎斯特</strong></td><td>Two-Step ADC</td><td>8–12 bit</td><td>10–200 MS/s</td><td>速度与面积功耗折中</td></tr>
            <tr><td><strong>奈奎斯特</strong></td><td>Dual-Slope ADC</td><td>12–18 bit</td><td>10S/s–10kS/s</td><td>抵消 RC 误差、强抑制 50/60Hz 干扰</td></tr>
          </tbody>
        </table>`
      : `<h4>Nyquist-Rate vs. Non-Nyquist ADC Architecture Comparison</h4>
        <table class="param-table">
          <thead><tr><th>Category</th><th>ADC Type</th><th>Resolution</th><th>Speed</th><th>Key Advantage</th></tr></thead>
          <tbody>
            <tr><td><strong>Non-Nyquist</strong></td><td>Sigma-Delta (ΣΔ)</td><td>14–22 bit</td><td>kHz–Tens MHz</td><td>Noise shaping, ultra-high ENOB, CT IAAF</td></tr>
            <tr><td><strong>Non-Nyquist</strong></td><td>Incremental ΣΔ</td><td>14–20 bit</td><td>Hz–kHz</td><td>Zero-latency MUX, ultra-high DC linearity</td></tr>
            <tr><td><strong>Non-Nyquist</strong></td><td>Noise-Shaping SAR</td><td>12–16 bit</td><td>MHz–Tens MHz</td><td>Low OSR + low-power SAR, top FoM</td></tr>
            <tr><td><strong>Nyquist</strong></td><td>SAR ADC</td><td>8–14 bit</td><td>kS/s–100MS/s</td><td>Ultra-low power, digital-friendly scaling</td></tr>
            <tr><td><strong>Nyquist</strong></td><td>Flash ADC</td><td>4–8 bit</td><td>GS/s range</td><td>Single-cycle conversion, highest speed</td></tr>
            <tr><td><strong>Nyquist</strong></td><td>Pipeline ADC</td><td>10–14 bit</td><td>10MS/s–1GS/s</td><td>High throughput, 1.5b/stage redundancy</td></tr>
            <tr><td><strong>Nyquist</strong></td><td>Two-Step ADC</td><td>8–12 bit</td><td>10–200 MS/s</td><td>Balanced speed, area & power</td></tr>
            <tr><td><strong>Nyquist</strong></td><td>Dual-Slope ADC</td><td>12–18 bit</td><td>10S/s–10kS/s</td><td>RC error cancels, 50/60 Hz mains rejection</td></tr>
          </tbody>
        </table>`;
    return `<div class="math-card">${formulaHTML}</div><div class="math-card">${compTable}</div>`;
  }

  return { CATALOG, getDisplayName, getDefaultStruct, getEffectiveBits, simulate, runDRSweep, renderDiagram, getMathHTML };
})();
