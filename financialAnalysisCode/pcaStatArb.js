// THIS CODE IS ENTIRELY AI GENERATED
/* Details:
Claude sonnet 5.6 @ medium
Prompt: 
1) Here is the financial analysis library: https://math.gb.net/financialAnalysisCode/financialInterface.js and here is the linear algebra library: https://math.gb.net/matrixSolver/matrixSolver.js
Write javascript code that uses my linear algebra library and financial analysis library to compute PCA-based statistical arbitrage. Include backtesting, 
efficient/cache-friendly data pulls, comments, and comments mixed in

EVERYTHING BELOW THIS IS AI ----
*/



/*
 * PCA statistical arbitrage (Avellaneda & Lee, 2010).
 */
const PCAStatArb = (() => {
  "use strict";

  const DEFAULTS = {
    pcaWindow: 252,      // returns used for the correlation matrix
    regWindow: 60,       // returns used for regression and OU fit
    numFactors: null,    // null = keep eigenvalues above the Marchenko-Pastur edge
    minKappa: 252 / 30,  // annualized reversion speed filter
    openLong: -1.25, openShort: 1.25,
    closeLong: -0.50, closeShort: 0.75,
    positionSize: 0.02,  // stock-leg notional per name, as a fraction of capital
    costPerSide: 0.0005  // 5 bp of traded notional
  };

  // One pullDataByTicker call per ticker.
  function loadSeries(tickers) {
    const map = new Map();
    for (const t of tickers) {
      const s = pullDataByTicker(t);
      if (s.length) map.set(t, s);
      else console.warn(`No data for ${t}`);
    }
    return map;
  }

  function logReturns(p) {
    const r = new Float64Array(p.length - 1);
    for (let t = 1; t < p.length; t++) r[t - 1] = Math.log(p[t] / p[t - 1]);
    return r;
  }

  // Least squares slope/intercept of y[t+1] on y[t], then OU parameters.
  function fitOU(X) {
    const x = X.subarray(0, X.length - 1), y = X.subarray(1);
    const n = x.length, mx = vectorMean(x), my = vectorMean(y);
    let sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) {
      sxx += (x[i] - mx) ** 2;
      sxy += (x[i] - mx) * (y[i] - my);
    }
    const b = sxy / sxx, a = my - b * mx;
    if (!(b > 0 && b < 1)) return null;   // no mean reversion
    let sse = 0;
    for (let i = 0; i < n; i++) sse += (y[i] - a - b * x[i]) ** 2;
    const mu = a / (1 - b);
    const sigmaEq = Math.sqrt(sse / (n - 2) / (1 - b * b));
    return {
      a, b, mu, sigmaEq,
      kappa: -252 * Math.log(b),
      halfLife: -Math.LN2 / Math.log(b),
      s: (X[X.length - 1] - mu) / sigmaEq
    };
  }

  // Signals using only prices up to and including index `end`.
  function computeSignals(seriesMap, end, options = {}) {
    const o = { ...DEFAULTS, ...options };
    if (end < o.pcaWindow) throw new Error("Not enough history before `end`");
    wipeMatrixMemory();

    const tickers = [], prices = [];
    for (const [ticker, s] of seriesMap) {
      const w = s.slice(end - o.pcaWindow, end + 1);
      if (w.length === o.pcaWindow + 1 && w.every(v => Number.isFinite(v) && v > 0)
          && w.some(v => v !== w[0])) {
        tickers.push(ticker);
        prices.push(w);
      }
    }
    const N = tickers.length, T = o.pcaWindow, L = o.regWindow;

    // 1. Correlation matrix and eigenpairs
    const [corr, Zm] = generateCovarianceMatrixFromPrices(prices, true);
    const lambdaPlus = (1 + Math.sqrt(marchenkoPasturEigenvalueDistribution(Zm).λ)) ** 2; // sigma^2 = 1
    const [E, e] = jacobiEigen(corr);
    const order = Array.from(e.keys()).sort((i, j) => e[j] - e[i]);
    const m = o.numFactors ?? order.filter(i => e[i] > lambdaPlus).length;
    if (m < 1 || m >= L - 1) throw new Error(`Unusable number of factors: ${m}`);

    // 2. Eigenportfolio weights v_k / sigma_k and factor returns
    const R = prices.map(logReturns);
    const sd = R.map(r => vectorStdDev(r));
    const Q = order.slice(0, m).map(col =>
      Float64Array.from({ length: N }, (_, k) => E.arr[k * N + col] / sd[k]));
    const F = Q.map(q => {
      const f = new Float64Array(L);
      for (let t = 0; t < L; t++)
        for (let k = 0; k < N; k++) f[t] += q[k] * R[k][T - L + t];
      return f;
    });

    // 3. Regression design: standardized factors, so X'X is well conditioned
    const fMean = F.map(f => vectorMean(f));
    const fSd = F.map((f, j) => Math.sqrt(f.reduce((a, v) => a + (v - fMean[j]) ** 2, 0) / (L - 1)));
    const D = new Matrix(L, m);
    for (let t = 0; t < L; t++)
      for (let j = 0; j < m; j++) D.arr[t * m + j] = (F[j][t] - fMean[j]) / fSd[j];
    const Dt = D.transpose();
    const pinv = Dt.multiply(D).inverse().multiply(Dt);   // m x L

    // 4. Residuals, OU fit, hedge for each stock
    const stocks = new Map();
    for (let i = 0; i < N; i++) {
      const y = R[i].slice(T - L);
      const yMean = vectorMean(y);
      const yc = y.map(v => v - yMean);
      const g = pinv.vecMultiply(yc);
      const fitted = D.vecMultiply(g);
      const X = new Float64Array(L);
      let sum = 0;
      for (let t = 0; t < L; t++) X[t] = (sum += yc[t] - fitted[t]);

      const ou = fitOU(X);
      const beta = Array.from(g, (v, j) => v / fSd[j]);
      // Stock weights of the position "long $1 of stock i, hedged"
      const weights = new Map(tickers.map(t => [t, 0]));
      weights.set(tickers[i], 1);
      for (let k = 0; k < N; k++) {
        let h = 0;
        for (let j = 0; j < m; j++) h -= beta[j] * Q[j][k];
        weights.set(tickers[k], weights.get(tickers[k]) + h);
      }
      stocks.set(tickers[i], {
        ...ou, tradable: ou !== null && ou.kappa > o.minKappa, beta, weights, X
      });
    }
    return { end, numFactors: m, lambdaPlus, eigenvalues: order.map(i => e[i]), stocks };
  }

  // -1 short, 0 flat, +1 long
  function nextPosition(current, sig, o) {
    if (!sig || !sig.tradable) return 0;
    if (current === 1 && sig.s <= o.closeLong) return 1;
    if (current === -1 && sig.s >= o.closeShort) return -1;
    if (sig.s < o.openLong) return 1;
    if (sig.s > o.openShort) return -1;
    return 0;
  }

  // Walk forward: decide at close t, earn the return from t to t+1.
  // Hedge weights are fixed when a trade is opened.
  function backtest(seriesMap, startIdx, endIdx, options = {}) {
    const o = { ...DEFAULTS, ...options };
    const open = new Map();          // ticker -> {side, weights}
    let held = new Map();            // net stock weights
    const daily = [];
    let turnover = 0;

    for (let t = startIdx; t < endIdx; t++) {
      const { stocks } = computeSignals(seriesMap, t, o);
      for (const ticker of seriesMap.keys()) {
        const current = open.get(ticker)?.side ?? 0;
        const next = nextPosition(current, stocks.get(ticker), o);
        if (next === 0) open.delete(ticker);
        else if (next !== current) open.set(ticker, { side: next, weights: stocks.get(ticker).weights });
      }

      const target = new Map();
      for (const { side, weights } of open.values())
        for (const [k, w] of weights)
          target.set(k, (target.get(k) ?? 0) + side * o.positionSize * w);

      let traded = 0;
      for (const k of new Set([...held.keys(), ...target.keys()]))
        traded += Math.abs((target.get(k) ?? 0) - (held.get(k) ?? 0));

      let pnl = -traded * o.costPerSide;
      for (const [k, w] of target) {
        const s = seriesMap.get(k);
        const r = s[t + 1] / s[t] - 1;
        if (Number.isFinite(r)) pnl += w * r;
      }
      held = target;
      turnover += traded;
      daily.push({ index: t + 1, pnl, positions: open.size,
                   gross: [...target.values()].reduce((a, w) => a + Math.abs(w), 0) });
    }

    const p = daily.map(d => d.pnl);
    const mean = vectorMean(p);
    const sdP = Math.sqrt(p.reduce((a, v) => a + (v - mean) ** 2, 0) / (p.length - 1));
    let equity = 1, peak = 1, maxDrawdown = 0;
    for (const v of p) {
      equity *= 1 + v;
      peak = Math.max(peak, equity);
      maxDrawdown = Math.max(maxDrawdown, 1 - equity / peak);
    }
    return {
      daily,
      totalReturn: equity - 1,
      annualReturn: 252 * mean,
      annualVol: Math.sqrt(252) * sdP,
      sharpe: sdP > 0 ? Math.sqrt(252) * mean / sdP : 0,
      maxDrawdown,
      avgDailyTurnover: turnover / daily.length
    };
  }

  return { DEFAULTS, loadSeries, fitOU, computeSignals, nextPosition, backtest };
})();