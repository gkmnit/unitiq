// One change at a time: actions and Stripe messages wait their turn, so two clicks never race
// each other on the same customer.
let tail = Promise.resolve();
function serial(fn) {
  const run = tail.then(fn, fn);
  tail = run.catch(() => {});
  return run;
}
module.exports = { serial };
