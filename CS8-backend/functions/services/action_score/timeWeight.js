function gaussianWeight(t, mu = 11, sigma = 5) {
  const coeff = 1 / (sigma * Math.sqrt(2 * Math.PI));
  const exponent = -Math.pow(t - mu, 2) / (2 * sigma * sigma);
  return coeff * Math.exp(exponent);
}

function computeTimeScore(stayTime, hasInteraction = false) {
  if (stayTime < 0.1) return 0; // noise
  if (stayTime < 1) return -0.1; // very fast
  if (stayTime <= 10) {
    const w = gaussianWeight(stayTime);
    return Math.min(0.2, (w / gaussianWeight(11)) * 0.2); // smooth bonus
  }
  if (stayTime <= 30) return hasInteraction ? 0 : -0.05;
  if (stayTime <= 120) return 0;
  return -0.1; // hard upper limit truncation
}

module.exports = { computeTimeScore };
