# CMOS ΣΔ ADC Interactive Design Studio

An interactive, static web platform (ready for **GitHub Pages**) for designing, visualizing, and simulating **CMOS Sigma-Delta ($\Sigma\Delta$) ADCs**.

## Key Features
- **Multi-Architecture Support**: Switch live between **Hybrid CT-DT**, **Full CT**, and **Full DT (SC)**; **Fully-Differential** and **Single-Ended**; **Lowpass** and **Bandpass ($f_s/4$)**; **CIFF** and **CIFB**; and **Low-Speed Biomedical (10 kHz)** vs. **High-Speed Wideband (2 MHz)** presets.
- **Interactive Loop Tuning**: Adjust modulator order ($L = 1\text{–}4$), $\mathrm{OSR}$ ($16\text{–}256$), quantizer bits ($1\text{–}4$ bit), $H_\infty$, Excess Loop Delay ($\tau_d / T_s$), local resonator zero optimization ($g_1$), and 1st-order DWA.
- **Dynamic Signal Flow Graph (SFG)**: Automatically redraws the full vector SVG block diagram as order/topology changes; click any block to inspect its transfer function and design role.
- **Interactive CMOS Building Blocks**: Vector schematics for CT Active-RC Integrator, CT Weighted Summer, DT Switched-Capacitor Integrator (with interactive **$\Phi_1$ / $\Phi_2$ clock-phase charge-flow toggle**), DT Passive Capacitive Summer, Bandpass $f_s/4$ Resonator, and 3-bit Flash + 1st-Order DWA DAC.
- **Real-Time Browser DSP Simulation**: Pure JavaScript complex pole-zero synthesis, $|\mathrm{NTF}(f)|$ & $|\mathrm{STF}(f)|$ (with CT sinc IAAF notch), and 4096-point Hann-windowed FFT PSD with live SQNR/ENOB calculation.
- **KaTeX LaTeX Rendering**: Dynamic mathematical equations for NTF/STF, SQNR, Hybrid IIT ELD compensation, and physical $R, C$ sizing.

## Deploy to GitHub Pages (3 Steps)
```bash
cd cmos_adc_studio
git init
git add .
git commit -m "Initial commit: CMOS Sigma-Delta ADC Interactive Design Studio"
git branch -M main
git remote add origin https://github.com/<YOUR_USERNAME>/<YOUR_REPO>.git
git push -u origin main
```
Then open **Settings → Pages → Build and deployment → Source: GitHub Actions** (the included `.github/workflows/pages.yml` deploys automatically).
