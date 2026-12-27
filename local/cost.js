'use strict';

/**
 * Cost of local work in USD. Electricity is power times time. Hardware is its price spread
 * over the hours it is expected to work, so idle hardware makes each request dearer.
 */
function localCost({ seconds, watts, kwhPrice, hardwarePrice = 0, years = 3, busyHours = 2 }) {
  for (const value of [seconds, watts, kwhPrice, hardwarePrice]) {
    if (!(Number.isFinite(value) && value >= 0)) throw new Error('Costs need numbers of 0 or more');
  }
  if (!(years > 0) || !(busyHours > 0 && busyHours <= 24)) throw new Error('Use more than 0 years and up to 24 busy hours a day');
  const energy = watts * seconds / 3.6e6 * kwhPrice;
  const hardware = hardwarePrice / (years * 365 * busyHours * 3600) * seconds;
  return { energy, hardware, total: energy + hardware };
}

// `price` is USD per million input and output tokens.
const hostedCost = ({ input, output }, price) => (input * price.input + output * price.output) / 1e6;

// Round up, so a small local cost never becomes free.
const usd = amount => (Math.ceil(amount * 1e6 - 1e-6) / 1e6).toFixed(6);

/**
 * One price per million tokens that gives the same total. The gateway needs a price per token,
 * but a local model costs time, so this fits only requests that look like the tested ones.
 */
const tokenPrice = ({ input, output }, total) => input + output ? Number((total / (input + output) * 1e6).toPrecision(3)) : null;

module.exports = { localCost, hostedCost, tokenPrice, usd };
