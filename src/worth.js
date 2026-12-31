// A cost estimate for an already decided workload. Amounts are in micro-dollars.
const InferWorth = (() => {
  function estimate(item, input = '') {
    const { checked, passed, requests, cost, candidateCost, bound } = item;
    if (!item.cheaper || !checked || !requests || item.status === 'Critical failure') return null;

    const saving = cost - candidateCost, perRequest = saving / requests, bad = checked - passed;
    const at = share => ({ share, limit: perRequest / share });
    const measured = bad ? at(bad / checked) : null, highest = at(1 - bound);
    const result = { saving, perRequest, measured, highest };
    const text = String(input).trim();
    if (!text) return result;
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return { problem: 'Enter a number of US dollars, 0 or more.' };
    const [whole, fraction = ''] = text.split('.');
    if (fraction.length > 6) return { problem: 'Use at most six decimal places.' };
    const price = Number(whole + fraction.padEnd(6, '0'));
    if (!Number.isSafeInteger(price)) return { problem: 'This amount is too large. Enter up to $9,007,199,254.740991.' };

    // Compare before rounding the period costs. A tie uses up the whole saving.
    const total = price * requests;
    if (measured) measured.cost = Math.round(total * measured.share);
    highest.cost = Math.round(total * highest.share);
    const outcome = total * bad >= saving * checked ? 'loss' : total * highest.share < saving ? 'pays' : 'depends';
    return { ...result, price, outcome, perThousand: price ? saving * 1000 / total : null };
  }

  return { estimate };
})();
if (typeof module !== 'undefined') module.exports = InferWorth;
