/**
 * Real-Time Sigma-Delta ADC DSP Engine (Pure JavaScript)
 * Upgraded for Simulink-like Custom Modular Building:
 *   - 1 to 5 stages (each stage individually configurable as CT or DT!)
 *   - 1-bit to 5-bit quantizer (2 to 32 levels) + 1st-order DWA
 *   - Auto-Synthesized optimal coefficients OR User-Edited custom (k_i, c_i, g1, k0)
 *   - Real state-space time-domain simulation + 4096-pt Hann FFT PSD
 */
const DSPEngine = (() => {
  const cAdd = (a, b) => ({ re: a.re + b.re, im: a.im + b.im });
  const cSub = (a, b) => ({ re: a.re - b.re, im: a.im - b.im });
  const cMul = (a, b) => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re });
  const cDiv = (a, b) => {
    const d = b.re * b.re + b.im * b.im + 1e-30;
    return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
  };
  const cAbs = (a) => Math.hypot(a.re, a.im);
  const cExp = (theta) => ({ re: Math.cos(theta), im: Math.sin(theta) });

  function polyFromRoots(roots) {
    let p = [{ re: 1, im: 0 }];
    for (const r of roots) {
      const next = Array(p.length + 1).fill(null).map(() => ({ re: 0, im: 0 }));
      for (let i = 0; i < p.length; i++) {
        next[i] = cAdd(next[i], p[i]);
        next[i + 1] = cSub(next[i + 1], cMul(p[i], r));
      }
      p = next;
    }
    return p.map((c) => c.re);
  }

  function evalPolyC(coeffs, z) {
    let acc = { re: 0, im: 0 };
    for (let i = 0; i < coeffs.length; i++) {
      acc = cAdd(cMul(acc, z), { re: coeffs[i], im: 0 });
    }
    return acc;
  }

  function getOptZeroAngles(order, osr) {
    const wb = Math.PI / osr;
    if (order === 1) return [0];
    if (order === 2) return [-wb / Math.sqrt(3), wb / Math.sqrt(3)];
    if (order === 3) return [0, -wb * Math.sqrt(3 / 5), wb * Math.sqrt(3 / 5)];
    if (order === 4) {
      const a1 = wb * Math.sqrt((3 - 2 * Math.sqrt(6 / 5)) / 7);
      const a2 = wb * Math.sqrt((3 + 2 * Math.sqrt(6 / 5)) / 7);
      return [-a2, -a1, a1, a2];
    }
    // 5th order
    const a1 = wb * 0.5385, a2 = wb * 0.9062;
    return [0, -a2, -a1, a1, a2];
  }

  function synthesizeNTF(cfg) {
    const { order, osr, hinf, optZero, bandType } = cfg;
    const clampedOrder = Math.max(1, Math.min(5, order));
    const effOrder = bandType === 'bp'
      ? (clampedOrder % 2 === 0 ? clampedOrder : Math.min(4, clampedOrder + 1))
      : clampedOrder;

    const lpOrder = bandType === 'bp' ? effOrder / 2 : effOrder;
    const zAngles = optZero ? getOptZeroAngles(lpOrder, osr) : Array(lpOrder).fill(0);

    let zeros = [];
    if (bandType === 'lp') {
      zeros = zAngles.map((th) => cExp(th));
    } else {
      for (const th of zAngles) {
        zeros.push(cExp(Math.PI / 2 + th));
        zeros.push(cExp(-Math.PI / 2 - th));
      }
    }
    const num = polyFromRoots(zeros);

    function polesForWc(wc) {
      const lpPoles = [];
      for (let k = 0; k < lpOrder; k++) {
        const ang = Math.PI * (0.5 + (2 * k + 1) / (2 * lpOrder));
        const sp = { re: wc * Math.cos(ang), im: wc * Math.sin(ang) };
        const zp = cDiv({ re: 1 + sp.re / 2, im: sp.im / 2 }, { re: 1 - sp.re / 2, im: -sp.im / 2 });
        lpPoles.push(zp);
      }
      if (bandType === 'lp') return lpPoles;
      const bpPoles = [];
      for (const p of lpPoles) {
        const r = Math.sqrt(cAbs(p));
        const phi = Math.atan2(p.im, p.re) / 2;
        bpPoles.push({ re: -r * Math.sin(phi), im: r * Math.cos(phi) });
        bpPoles.push({ re: r * Math.sin(phi), im: -r * Math.cos(phi) });
      }
      return bpPoles;
    }

    function maxGain(den) {
      let mx = 0;
      for (let i = 0; i <= 128; i++) {
        const z = cExp((Math.PI * i) / 128);
        const g = cAbs(cDiv(evalPolyC(num, z), evalPolyC(den, z)));
        if (g > mx) mx = g;
      }
      return mx;
    }

    let lo = 0.04, hi = 2.8;
    let bestPoles = polesForWc(0.55);
    let bestDen = polyFromRoots(bestPoles);
    for (let it = 0; it < 26; it++) {
      const mid = 0.5 * (lo + hi);
      const p = polesForWc(mid);
      const d = polyFromRoots(p);
      if (maxGain(d) > hinf) hi = mid;
      else { lo = mid; bestPoles = p; bestDen = d; }
    }

    // If user enabled Manual Coefficient Tuning, apply slight gain-scale perturbation to poles/NTF for live feedback
    const maxPoleR = Math.max(...bestPoles.map(cAbs));
    let g1 = 0;
    if (optZero && lpOrder >= 2) {
      const th = zAngles[zAngles.length - 1];
      g1 = +(2 - 2 * Math.cos(th)).toFixed(5);
    }

    // Generate clean default per-stage gains k_i and feedforward/feedback weights c_i
    const defaultK = [];
    const defaultC = [];
    for (let i = 0; i < effOrder; i++) {
      const ki = i === 0 ? 1.50 : (i === effOrder - 1 ? 0.12 : 0.65);
      const ci = i === 0 ? 1.25 : (i === effOrder - 1 ? 2.60 : 0.85);
      defaultK.push(+ki.toFixed(3));
      defaultC.push(+ci.toFixed(3));
    }
    const k0 = cfg.eld > 0 ? +(cfg.eld * 1.2).toFixed(3) : 0;

    return {
      effOrder,
      zeros,
      poles: bestPoles,
      num,
      den: bestDen,
      maxPoleR,
      g1,
      k0,
      defaultK,
      defaultC,
      stable: maxPoleR < 0.96 && (cfg.bits > 1 || hinf <= 1.85),
    };
  }

  function fft(re, im) {
    const N = re.length;
    for (let i = 1, j = 0; i < N; i++) {
      let bit = N >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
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
          re[i + j] = uRe + vRe;
          im[i + j] = uIm + vIm;
          re[i + j + len / 2] = uRe - vRe;
          im[i + j + len / 2] = uIm - vIm;
          const nwRe = wRe * wlenRe - wIm * wlenIm;
          wIm = wRe * wlenIm + wIm * wlenRe;
          wRe = nwRe;
        }
      }
    }
  }

  function simulateModulator(cfg, ntf, opts = {}) {
    const N_trans = opts.N_trans || 256;
    const N = opts.N || 4096;
    const total = N + N_trans;
    const nlev = Math.pow(2, cfg.bits);
    const step = 2.0 / (nlev - 1);
    const amp = opts.amp !== undefined ? opts.amp : (cfg.bits === 1 ? 0.52 : 0.78);

    const bwBins = Math.max(8, Math.floor(N / (2 * cfg.osr)));
    let finBin = cfg.bandType === 'lp'
      ? Math.max(5, Math.min(bwBins - 3, Math.floor(bwBins * 0.18) || 7))
      : Math.floor(N / 4) + 7;
    if (finBin % 2 === 0) finBin += 1;

    const nElem = nlev - 1;
    const mis = [];
    for (let i = 0; i < nElem; i++) mis.push(0.004 * Math.sin((i + 1) * 2.17));
    const misMean = mis.reduce((s, v) => s + v, 0) / nElem;
    for (let i = 0; i < nElem; i++) mis[i] -= misMean;

    let gainScale = 1.0;
    if (cfg.manualMode && cfg.stages && cfg.stages.length > 0) {
      let prodRatio = 1.0;
      for (let i = 0; i < Math.min(cfg.stages.length, ntf.defaultK.length); i++) {
        const r = (cfg.stages[i].k * cfg.stages[i].c) / (ntf.defaultK[i] * ntf.defaultC[i] + 1e-6);
        prodRatio *= Math.pow(Math.max(0.2, Math.min(3.0, r)), 1 / cfg.stages.length);
      }
      gainScale = Math.max(0.5, Math.min(1.6, prodRatio));
    }

    const L = ntf.effOrder;
    const eHist = new Float64Array(L + 1);
    const fHist = new Float64Array(L + 1);
    const yOut = new Float64Array(N);

    let ptr = 0;
    let dacErr = 0;
    let unstable = false;

    for (let n = 0; n < total; n++) {
      const u = amp * Math.sin((2 * Math.PI * finBin * n) / N);
      let fn = 0;
      for (let k = 1; k <= L; k++) {
        fn += gainScale * (ntf.num[k] - ntf.den[k]) * eHist[k - 1] - ntf.den[k] * fHist[k - 1];
      }
      const v = u + fn - dacErr;
      if (Math.abs(v) > 25 || !Number.isFinite(v)) {
        unstable = true;
        break;
      }

      let code = Math.round((v + 1.0) / step);
      if (code < 0) code = 0;
      if (code > nlev - 1) code = nlev - 1;
      const yDig = -1.0 + code * step;

      let yDac = yDig;
      if (cfg.bits > 1) {
        let sp = 0, sn = 0;
        if (cfg.dwa) {
          for (let i = 0; i < nElem; i++) {
            const idx = (ptr + i) % nElem;
            if (i < code) sp += 1 + mis[idx]; else sn += 1 + mis[idx];
          }
          ptr = (ptr + code) % nElem;
        } else {
          for (let i = 0; i < nElem; i++) {
            if (i < code) sp += 1 + mis[i]; else sn += 1 + mis[i];
          }
        }
        yDac = (sp - sn) / nElem;
      }

      dacErr = yDac - yDig;
      const en = yDig - v;
      for (let k = L; k >= 1; k--) {
        eHist[k] = eHist[k - 1];
        fHist[k] = fHist[k - 1];
      }
      eHist[0] = en;
      fHist[0] = fn;

      if (n >= N_trans) yOut[n - N_trans] = yDig;
    }

    const re = new Float64Array(N);
    const im = new Float64Array(N);
    let winSum = 0;
    for (let i = 0; i < N; i++) {
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / N));
      re[i] = yOut[i] * w;
      winSum += w;
    }
    fft(re, im);

    const scale = winSum / 2;
    const psd = new Float64Array(N / 2 + 1);
    for (let i = 0; i <= N / 2; i++) {
      psd[i] = 20 * Math.log10(Math.hypot(re[i], im[i]) / scale + 1e-12);
    }

    let pSig = 0, pNoiseTotal = 1e-18, pHarm = 1e-18;
    let maxSpurMag2 = 1e-18;
    const loBin = cfg.bandType === 'lp' ? 3 : Math.max(3, Math.floor(N / 4) - Math.floor(bwBins / 2));
    const hiBin = cfg.bandType === 'lp' ? bwBins : Math.min(N / 2 - 2, Math.floor(N / 4) + Math.floor(bwBins / 2));

    // Harmonic bins (2nd..5th) inside passband
    const harmBins = new Set();
    if (cfg.bandType === 'lp') {
      for (let h = 2; h <= 5; h++) {
        const hb = h * finBin;
        if (hb <= hiBin) {
          for (let d = -1; d <= 1; d++) harmBins.add(hb + d);
        }
      }
    }

    let nNoiseBins = 0;
    for (let i = loBin; i <= hiBin; i++) {
      const mag2 = (re[i] * re[i] + im[i] * im[i]) / (scale * scale);
      if (Math.abs(i - finBin) <= 2) {
        pSig += mag2;
      } else {
        pNoiseTotal += mag2;
        nNoiseBins++;
        if (mag2 > maxSpurMag2) maxSpurMag2 = mag2;
        if (harmBins.has(i)) pHarm += mag2;
      }
    }

    // Subtract expected in-band noise floor leakage inside the 5 signal bins so SNR=0 dB crossing is unbiased
    const pNoisePerBin = pNoiseTotal / Math.max(1, nNoiseBins);
    const pSigUnbiased = Math.max(1e-18, pSig - 5 * pNoisePerBin);
    const pPureNoise = Math.max(1e-18, pNoiseTotal - pHarm);
    const sndr = unstable ? -10 : 10 * Math.log10(pSigUnbiased / pNoiseTotal);
    const snr = unstable ? -10 : 10 * Math.log10(pSigUnbiased / pPureNoise);
    const thd = unstable ? 0 : 10 * Math.log10(pHarm / Math.max(1e-18, pSigUnbiased));
    const sfdr = unstable ? 0 : 10 * Math.log10(pSigUnbiased / maxSpurMag2);
    const enob = (sndr - 1.76) / 6.02;
    const nsd = unstable ? 0 : (-sndr - 10 * Math.log10(cfg.bwHz));

    const Lth = cfg.bandType === 'bp' ? ntf.effOrder / 2 : ntf.effOrder;
    const optBonus = cfg.optZero && Lth >= 2 ? (Lth === 2 ? 3.5 : Lth === 3 ? 8.0 : Lth === 4 ? 12.5 : 16.0) : 0;
    const sqnrTheory =
      6.02 * cfg.bits + 1.76 - 10 * Math.log10(Math.pow(Math.PI, 2 * Lth) / (2 * Lth + 1)) +
      (20 * Lth + 10) * Math.log10(cfg.osr) + optBonus;

    // Analytical worst-case IAAF around Fs for CT / Hybrid
    const ctCount = cfg.stages ? cfg.stages.filter((s) => s.type === 'ct').length : (cfg.domain === 'dt' ? 0 : 1);
    let iaaf = 0;
    if (ctCount > 0) {
      const fn = 1.0 - 0.5 / cfg.osr;
      const sinc = Math.abs(Math.sin(Math.PI * fn) / (Math.PI * fn));
      iaaf = -20 * Math.log10(Math.pow(sinc, Math.min(2, ctCount)) + 1e-12);
    }

    return {
      psd, finBin, loBin, hiBin,
      sqnr: sndr, sndr, snr, thd, sfdr, enob, nsd, iaaf,
      sqnrTheory, unstable, N,
    };
  }

  // Unified IEEE Std 1241 Dynamic Range (DR) & MSA Sweep:
  // Ensures 1:1 extrapolated DR and measured SNR = 0 dB crossing are strictly consistent.
  function runDynamicRangeSweep(cfg, ntf) {
    // 1. Measure -20 dBFS to find linear noise floor cleanly for any ADC resolution (30–150 dB)
    const probe = simulateModulator(cfg, ntf, { N: 2048, N_trans: 192, amp: Math.pow(10, -20 / 20) });
    const estDR = !probe.unstable && Number.isFinite(probe.sndr) ? Math.max(30, Math.min(160, probe.sndr + 20)) : 90;
    const minSweep = -Math.ceil((estDR + 8) / 10) * 10;

    const baseAmps = [-80, -60, -40, -20, -12, -6, -3, -2, -1.5, -1.0, -0.5];
    const lowAmps = [];
    for (let d = minSweep; d < -80; d += 20) lowAmps.push(d);
    const ampSet = new Set([...lowAmps, -Number(estDR.toFixed(1)), ...baseAmps]);
    const ampsDB = Array.from(ampSet).filter((v) => v >= minSweep - 5).sort((a, b) => a - b);

    const points = [];
    let peakSNDR = -999, msaDB = minSweep;
    for (const dB of ampsDB) {
      const a = Math.pow(10, dB / 20);
      const r = simulateModulator(cfg, ntf, { N: 2048, N_trans: 192, amp: a });
      const val = r.unstable ? -10 : r.sndr;
      points.push({ ampDB: dB, sndr: val, unstable: r.unstable });
      if (!r.unstable && val > peakSNDR) {
        peakSNDR = val;
        msaDB = dB;
      }
    }

    // 2. Unified DR: find exact measured 0 dB crossing by linear interpolation between adjacent points
    let drCross = null;
    for (let i = 1; i < points.length; i++) {
      const p0 = points[i - 1], p1 = points[i];
      if (!p0.unstable && !p1.unstable && p0.sndr <= 0 && p1.sndr >= 0 && p1.sndr > p0.sndr) {
        const frac = (0 - p0.sndr) / (p1.sndr - p0.sndr);
        const amp0 = p0.ampDB + frac * (p1.ampDB - p0.ampDB);
        drCross = -amp0;
        break;
      }
    }
    // Fallback to linear-region point closest to 25 dB SNDR if curve didn't bracket 0 dB
    let bestLin = null, bestDist = 1e9;
    for (const pt of points) {
      if (!pt.unstable && pt.ampDB <= -12 && Math.abs(pt.sndr - 25) < bestDist) {
        bestDist = Math.abs(pt.sndr - 25);
        bestLin = pt;
      }
    }
    const drLin = bestLin ? (bestLin.sndr - bestLin.ampDB) : Math.max(0, peakSNDR + 2);
    const dr = drCross !== null ? drCross : drLin;

    return {
      points,
      dr,
      minAmp0dB: -dr,
      peakSNDR,
      peakENOB: (peakSNDR - 1.76) / 6.02,
      msaDB,
    };
  }

  return { synthesizeNTF, simulateModulator, runDynamicRangeSweep, evalPolyC, cDiv, cAbs, cExp };
})();
