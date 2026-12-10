const standardNormalCDF = (x) => {
    return erfc(-x/Math.sqrt(2))/2;
}

const erfc = (x) => {
    let s = x;
    let tn = x;
    for(let n = 1; n <= 100; n++) {
        tn *= - x * x / n;
        s += tn / (2 * n + 1);
    }

    return 1 - s * 2 / Math.sqrt(Math.PI);
}

const blackScholesComputeDPlus = (assetPrice, strikePrice, timeToMaturity, riskFreeRate, assetVolatility, dividendq = 0) => {
    const numerator = Math.log(assetPrice / strikePrice) + (riskFreeRate - dividendq + assetVolatility * assetVolatility / 2) * timeToMaturity;
    const denominator = assetVolatility * Math.sqrt(timeToMaturity);

    return numerator / denominator;
}

const blackScholesCallOptionDelta = (assetPrice, strikePrice, timeToMaturity, riskFreeRate, assetVolatility) => {
    return standardNormalCDF(blackScholesComputeDPlus(assetPrice, strikePrice, timeToMaturity, riskFreeRate, assetVolatility));
}

const blackScholesPutOptionDelta = (assetPrice, strikePrice, timeToMaturity, riskFreeRate, assetVolatility) => {
    return -standardNormalCDF(-blackScholesComputeDPlus(assetPrice, strikePrice, timeToMaturity, riskFreeRate, assetVolatility));
}

const blackScholesGamma = (assetPrice, strikePrice, timeToMaturity, riskFreeRate, assetVolatility) => {
    const dPlus = blackScholesComputeDPlus(assetPrice, strikePrice, timeToMaturity, riskFreeRate, assetVolatility);
    return Math.exp(-dPlus * dPlus / 2) / (Math.sqrt(2 * Math.PI *  timeToMaturity) * assetPrice * assetVolatility);
}

const blackScholesCallOptionPrice = (assetPrice, strikePrice, timeToMaturity, riskFreeRate, assetVolatility, dividendq = 0) => {
    const F = assetPrice * Math.exp((riskFreeRate - dividendq) * timeToMaturity);
    const d1 = blackScholesComputeDPlus(assetPrice, strikePrice, timeToMaturity, riskFreeRate, assetVolatility, dividendq = 0);
    const d2 = d1 - assetVolatility * Math.sqrt(timeToMaturity);
    
    return Math.exp(-riskFreeRate * timeToMaturity) * (F * standardNormalCDF(d1) - strikePrice * standardNormalCDF(d2));
}

const blackScholesPutOptionPrice = (assetPrice, strikePrice, timeToMaturity, riskFreeRate, assetVolatility, dividendq = 0) => {
    const F = assetPrice * Math.exp((riskFreeRate - dividendq) * timeToMaturity);
    const d1 = blackScholesComputeDPlus(assetPrice, strikePrice, timeToMaturity, riskFreeRate, assetVolatility, dividendq = 0);
    const d2 = d1 - assetVolatility * Math.sqrt(timeToMaturity);

    return Math.exp(-riskFreeRate * timeToMaturity) * (strikePrice * standardNormalCDF(-d2) - F * standardNormalCDF(-d1));
}

