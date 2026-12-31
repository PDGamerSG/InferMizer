// Invented people, models and figures. The generator is seeded so every visit shows the same data.
const InferSample = (() => {
  // name, team, task, current, candidate, requests a day, micros per request (current, candidate), checks, passes, critical
  const workloads = [
    ['Priya', 'HR', 'Email drafting', 'Large', 'Small', 64, 21000, 1900, 240, 236, 0],
    ['Neha', 'Support', 'Refund replies', 'Large', 'Small', 210, 14500, 1200, 420, 409, 0],
    ['Aman', 'Marketing', 'Social captions', 'Large', 'Small', 48, 17000, 1500, 150, 148, 0],
    ['Sneha', 'Finance', 'Invoice extraction', 'Large', 'Medium', 92, 26000, 7400, 300, 288, 0],
    ['Rahul', 'Engineering', 'Code documentation', 'Large', 'Medium', 55, 38000, 10500, 90, 86, 0],
    ['Rahul', 'Engineering', 'Complex debugging', 'Large', 'Medium', 38, 92000, 26000, 120, 81, 0],
    ['Arjun', 'Engineering', 'Architecture review', 'Large', 'Medium', 14, 118000, 33000, 60, 41, 0],
    ['Sneha', 'Finance', 'Policy questions', 'Large', 'Small', 30, 24000, 2100, 160, 157, 1],
    ['Aman', 'Marketing', 'Campaign briefs', 'Large', 'Medium', 18, 45000, 12800, 30, 30, 0],
    ['Meera', 'Sales', 'Follow-up emails', 'Large', 'Small', 76, 31000, 2700, 300, 294, 0],
    ['Meera', 'Sales', 'Meeting notes', 'Large', 'Small', 34, 29000, 2600, 0, 0, 0],
    ['Neha', 'Support', 'Ticket tagging', 'Small', 'Medium', 140, 900, 3100, 80, 79, 0]
  ];
  // The failures of this workload all fall in the last days, to show a recent drop in quality.
  const falling = 'Invoice extraction';
  const days = 30, end = Date.UTC(2026, 11, 27);

  function rows() {
    let seed = 27;
    const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
    // Spread a total over the days so that the daily counts add up exactly.
    const share = (total, day) => Math.floor(total * (day + 1) / days) - Math.floor(total * day / days);
    const list = [];
    list.records = [];
    for (const [employee, team, task, current, candidate, volume, price, cheaper, checks, passes, critical] of workloads) {
      for (let day = 0; day < days; day++) {
        const date = new Date(end - (days - 1 - day) * 86400000);
        const weekend = date.getUTCDay() % 6 === 0;
        const checked = share(checks, day), failures = checks - passes;
        // Nobody can check more answers than were given.
        const requests = Math.max(1, checked, Math.round(volume * (weekend ? 0.15 : 0.85 + random() * 0.3)));
        const failed = task === falling ? (day >= days - failures / 2 ? 2 : 0) : share(failures, day);
        const labels = { date: date.toISOString().slice(0, 10), employee, team, task, current, candidate };
        list.push({ ...labels, requests, cost: requests * price, candidateCost: requests * cheaper, checked: 0, passed: 0, critical: 0 });
        for (let i = 0; i < checked; i++) {
          const id = list.records.length.toString(16).padStart(16, '0');
          list.records.push({ ...labels, type: 'check', v: 1, id, family: id, basis: 'rule', sure: true,
            outcome: i < failed ? 'fail' : 'pass', critical: day === days - 1 && i < critical,
            costMicros: price, candidateCostMicros: cheaper });
        }
      }
    }
    return list;
  }
  return { rows };
})();
if (typeof module !== 'undefined') module.exports = InferSample;
