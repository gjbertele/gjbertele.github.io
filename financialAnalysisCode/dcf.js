/* THIS CODE IS MOSTLY AI GENERATED */

/* ---------- SEC companyfacts helpers ---------- */

const padCIK = (cik) => String(cik).replace(/\D/g, '').padStart(10, '0');

const REVENUE_TAGS = [
    'Revenues',
    'RevenueFromContractWithCustomerExcludingAssessedTax',
    'RevenueFromContractWithCustomerIncludingAssessedTax',
    'SalesRevenueNet'
];
const CFO_TAGS = ['NetCashProvidedByUsedInOperatingActivities'];
const CAPEX_TAGS = [
    'PaymentsToAcquirePropertyPlantAndEquipment',
    'PaymentsToAcquireProductiveAssets'
];
const CASH_TAGS = [
    'CashAndCashEquivalentsAtCarryingValue',
    'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents'
];
const SHORT_INVESTMENT_TAGS = [
    'MarketableSecuritiesCurrent',
    'AvailableForSaleSecuritiesDebtSecuritiesCurrent',
    'ShortTermInvestments'
];
const DEBT_TAGS = [
    'LongTermDebtNoncurrent',
    'LongTermDebt',
    'LongTermDebtAndCapitalLeaseObligations'
];
const SHORT_DEBT_TAGS = ['LongTermDebtCurrent', 'DebtCurrent', 'ShortTermBorrowings'];
const DILUTED_SHARE_TAGS = ['WeightedAverageNumberOfDilutedSharesOutstanding'];

const DAY_MS = 86400000;

// Returns the raw list of facts for the first tag that has data, preferring the one with the most recent filing.
const getFacts = (data, tags, unit = 'USD', taxonomy = 'us-gaap') => {
    let best = null;
    let bestEnd = '';

    for (const tag of tags) {
        const entries = data?.facts?.[taxonomy]?.[tag]?.units?.[unit];
        if (!entries || entries.length === 0) continue;
        const latestEnd = entries.reduce((m, e) => (e.end > m ? e.end : m), '');
        if (latestEnd > bestEnd) {
            bestEnd = latestEnd;
            best = entries;
        }
    }
    return best || [];
};

// Annual flow values (income / cash flow statement items): ~1 year duration, from 10-K filings.
// Deduplicates by period end, keeping the most recently filed value (handles restatements).
const getAnnualSeries = (data, tags, unit = 'USD') => {
    const entries = getFacts(data, tags, unit).filter(e => {
        if (!e.start || !e.end) return false;
        if (!/^10-K/.test(e.form || '')) return false;
        const days = (new Date(e.end) - new Date(e.start)) / DAY_MS;
        return days > 350 && days < 380;
    });

    const byEnd = new Map();
    for (const e of entries) {
        const prev = byEnd.get(e.end);
        if (!prev || e.filed > prev.filed) byEnd.set(e.end, e);
    }

    return [...byEnd.values()]
        .sort((a, b) => a.end.localeCompare(b.end))
        .map(e => ({ end: e.end, val: e.val }));
};

// Latest point-in-time (balance sheet) value. Returns 0 if the tag family has no data.
const getLatestInstant = (data, tags, unit = 'USD') => {
    const entries = getFacts(data, tags, unit);
    if (entries.length === 0) return 0;
    const latest = entries.reduce((a, b) => (b.end > a.end || (b.end === a.end && b.filed > a.filed) ? b : a));
    return latest.val;
};

const getSharesOutstanding = (data) => {
    // Cover-page share count is the most current
    const dei = getFacts(data, ['EntityCommonStockSharesOutstanding'], 'shares', 'dei');
    if (dei.length > 0) {
        const latest = dei.reduce((a, b) => (b.end > a.end || (b.end === a.end && b.filed > a.filed) ? b : a));
        return latest.val;
    }
    const diluted = getAnnualSeries(data, DILUTED_SHARE_TAGS, 'shares');
    return diluted.length > 0 ? diluted[diluted.length - 1].val : NaN;
};

const cagr = (first, last, years) => {
    if (first <= 0 || last <= 0 || years <= 0) return NaN;
    return Math.pow(last / first, 1 / years) - 1;
};

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/* ---------- DCF core (pure math, no network) ---------- */

const discountedCashFlow = ({ baseFCF, growthStart, terminalGrowth, wacc, years }) => {
    if (wacc <= terminalGrowth) throw new Error('WACC must be greater than terminal growth rate.');

    const projections = [];
    let fcf = baseFCF;
    let pvSum = 0;

    for (let t = 1; t <= years; t++) {
        // Growth fades linearly from growthStart toward terminalGrowth over the projection window
        const g = growthStart + (terminalGrowth - growthStart) * ((t - 1) / Math.max(1, years - 1));
        fcf *= 1 + g;
        const discountFactor = 1 / Math.pow(1 + wacc, t);
        const pv = fcf * discountFactor;
        pvSum += pv;
        projections.push({ year: t, growth: g, fcf, discountFactor, pv });
    }

    const terminalValue = (fcf * (1 + terminalGrowth)) / (wacc - terminalGrowth);
    const pvTerminal = terminalValue / Math.pow(1 + wacc, years);

    return {
        projections,
        pvCashFlows: pvSum,
        terminalValue,
        pvTerminal,
        enterpriseValue: pvSum + pvTerminal
    };
};

/* ---------- Main entry point ---------- */

/**
 * Runs a DCF using SEC XBRL company facts.
 *
 * @param {string|number} CIK  Company CIK (zero-padding handled for you)
 * @param {object} options
 *   wacc           discount rate (default 0.09)
 *   terminalGrowth perpetual growth rate (default 0.025)
 *   years          explicit projection years (default 5)
 *   growth         override for starting FCF growth rate (default: historical CAGR, clamped)
 *   baseYears      number of trailing years of FCF to average for the base (default 1 = latest year)
 *   currentPrice   optional market price per share, to compute upside/downside
 */
const runDCF = async (CIK, options = {}) => {
    const {
        wacc = 0.09,
        terminalGrowth = 0.025,
        years = 5,
        growth = null,
        baseYears = 1,
        currentPrice = null
    } = options;

    const data = await lookupCIK(padCIK(CIK));
    if (!data) throw new Error(`Could not retrieve SEC data for CIK ${CIK}.`);

    // --- Historical free cash flow = CFO - CapEx ---
    const cfo = getAnnualSeries(data, CFO_TAGS);
    const capex = getAnnualSeries(data, CAPEX_TAGS);
    const revenue = getAnnualSeries(data, REVENUE_TAGS);

    const capexByEnd = new Map(capex.map(c => [c.end, c.val]));
    const fcfHistory = cfo
        .filter(c => capexByEnd.has(c.end))
        .map(c => ({ end: c.end, cfo: c.val, capex: capexByEnd.get(c.end), fcf: c.val - capexByEnd.get(c.end) }));

    if (fcfHistory.length === 0) throw new Error('No annual operating cash flow / capex history found for this company.');

    const recent = fcfHistory.slice(-baseYears);
    const baseFCF = recent.reduce((s, r) => s + r.fcf, 0) / recent.length;

    if (baseFCF <= 0) {
        throw new Error(`Base free cash flow is non-positive (${baseFCF.toLocaleString()}); a simple FCF DCF is not meaningful here.`);
    }

    // --- Starting growth: FCF CAGR, falling back to revenue CAGR, then a conservative default ---
    let growthSource = 'user override';
    let growthStart = growth;
    if (growthStart === null) {
        const f = fcfHistory;
        growthStart = cagr(f[0].fcf, f[f.length - 1].fcf, f.length - 1);
        growthSource = `FCF CAGR over ${f.length - 1} yrs`;

        if (!Number.isFinite(growthStart) && revenue.length >= 2) {
            growthStart = cagr(revenue[0].val, revenue[revenue.length - 1].val, revenue.length - 1);
            growthSource = `revenue CAGR over ${revenue.length - 1} yrs`;
        }
        if (!Number.isFinite(growthStart)) {
            growthStart = 0.03;
            growthSource = 'default (insufficient history)';
        }
        growthStart = clamp(growthStart, -0.05, 0.25);
    }

    // --- Run the model ---
    const dcf = discountedCashFlow({ baseFCF, growthStart, terminalGrowth, wacc, years });

    // --- Enterprise value -> equity value ---
    const cash = getLatestInstant(data, CASH_TAGS) + getLatestInstant(data, SHORT_INVESTMENT_TAGS);
    const debt = getLatestInstant(data, DEBT_TAGS) + getLatestInstant(data, SHORT_DEBT_TAGS);
    const equityValue = dcf.enterpriseValue - debt + cash;
    const shares = getSharesOutstanding(data);
    const intrinsicValuePerShare = equityValue / shares;

    // --- Sensitivity table: WACC x terminal growth ---
    const waccGrid = [-0.02, -0.01, 0, 0.01, 0.02].map(d => wacc + d);
    const gGrid = [-0.01, -0.005, 0, 0.005, 0.01].map(d => terminalGrowth + d);
    const sensitivity = waccGrid.map(w =>
        gGrid.map(g => {
            if (w <= g) return null;
            const r = discountedCashFlow({ baseFCF, growthStart, terminalGrowth: g, wacc: w, years });
            return (r.enterpriseValue - debt + cash) / shares;
        })
    );

    const valuePerShareStdDev = vectorStdDev(convertRowsToMatrixArr(sensitivity));
    const expectedΔVΔgrowthPercent = sensitivity.map(w => w = w.map((i,v) => i = (i - w[v-1]) / 0.5).slice(1).reduce((a,b) => a + b) / 4).reduce((a,b) => a + b) / 5; 
    const expectedΔVΔwaccPercent = [0, 1, 2, 3, 4].map(i => i = [1, 2, 3, 4].map(j => j = sensitivity[j][i] - sensitivity[j-1][i]).reduce((a,b) => a + b) / 4).reduce((a,b) => a + b) / 5;
    
    return {
        company: data.entityName,
        cik: data.cik,
        inputs: { wacc, terminalGrowth, years, growthStart, growthSource, baseFCF, baseYears },
        history: { fcf: fcfHistory, revenue },
        projections: dcf.projections,
        valuation: {
            pvCashFlows: dcf.pvCashFlows,
            terminalValue: dcf.terminalValue,
            pvTerminal: dcf.pvTerminal,
            terminalShareOfEV: dcf.pvTerminal / dcf.enterpriseValue,
            enterpriseValue: dcf.enterpriseValue,
            cash,
            debt,
            equityValue,
            shares,
            intrinsicValuePerShare,
            ...(currentPrice !== null && {
                currentPrice,
                upside: intrinsicValuePerShare / currentPrice - 1
            })
        },
        sensitivity: { 
            waccGrid, 
            terminalGrowthGrid: gGrid, 
            valuePerShare: sensitivity, 
            valuePerShareStdDev, 
            expectedΔVΔgrowthPercent, 
            expectedΔVΔwaccPercent 
        }
    };
};

/* Pretty-prints a runDCF result to the console */
const printDCF = (r) => {
    const $ = (x) => (Math.abs(x) >= 1e9 ? (x / 1e9).toFixed(2) + 'B' : (x / 1e6).toFixed(1) + 'M');
    const pct = (x) => (x * 100).toFixed(2) + '%';
    const v = r.valuation;

    console.log(`DCF: ${r.company} (CIK ${r.cik})`);
    console.log(`WACC ${pct(r.inputs.wacc)} | terminal g ${pct(r.inputs.terminalGrowth)} | start growth ${pct(r.inputs.growthStart)} (${r.inputs.growthSource})`);
    console.log(`Base FCF: $${$(r.inputs.baseFCF)}`);
    console.table(r.projections.map(p => ({ year: p.year, growth: pct(p.growth), fcf: '$' + $(p.fcf), pv: '$' + $(p.pv) })));
    console.log(`PV of FCFs: $${$(v.pvCashFlows)} | PV of terminal: $${$(v.pvTerminal)} (${pct(v.terminalShareOfEV)} of EV)`);
    console.log(`EV: $${$(v.enterpriseValue)} | cash: $${$(v.cash)} | debt: $${$(v.debt)} | equity: $${$(v.equityValue)}`);
    console.log(`Shares: ${(v.shares / 1e6).toFixed(1)}M | Intrinsic value/share: $${v.intrinsicValuePerShare.toFixed(2)}`);
    if (v.currentPrice) console.log(`Current price: $${v.currentPrice} | upside: ${pct(v.upside)}`);

    console.log('Sensitivity (value per share): rows = WACC, cols = terminal growth');
    const table = {};
    r.sensitivity.waccGrid.forEach((w, i) => {
        table[pct(w)] = {};
        r.sensitivity.terminalGrowthGrid.forEach((g, j) => {
            const val = r.sensitivity.valuePerShare[i][j];
            table[pct(w)][pct(g)] = val === null ? 'n/a' : '$' + val.toFixed(2);
        });
    });
    console.table(table);
};

/* Example:
runDCF('320193', { wacc: 0.085, terminalGrowth: 0.025, baseYears: 3, currentPrice: 190 }).then(printDCF);   // Apple
*/