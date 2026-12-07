// Score named terms in saved ASR output using the same correction function as the site.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {correct} = require('../dist/korean-corrections.js');

const fixture = process.argv[2] || path.join(__dirname, 'phrase_cases.json');
const {clips, synthetic} = JSON.parse(fs.readFileSync(fixture, 'utf8'));

function termScore(text, terms) {
  return terms.map(({term, pattern, count = 1}) => {
    const hits = [...text.normalize('NFKC').matchAll(new RegExp(pattern, 'gu'))].length;
    return {term, count, hits, exact: hits === count};
  });
}

const totals = {};
for (const clip of [...clips, ...synthetic]) {
  const {id, split, raw, terms = [], preserve = false, expectedAfter} = clip;
  assert.equal(typeof raw, 'string', id);
  assert.ok(['development','holdout','followup','control','synthetic'].includes(split), id);
  if (split !== 'synthetic') assert.notEqual(clip.rejected, true, id);
  const after = correct(raw).text;
  const original = termScore(raw, terms);
  const corrected = termScore(after, terms);
  const changed = after !== raw;
  const total = totals[split] ??= {
    clips: 0, targets: 0, correctBefore: 0, correctAfter: 0, recovered: 0,
    regressed: 0, changed: 0, unchangedChecks: 0, unexpectedChanges: 0,
  };
  total.clips++;
  total.targets += terms.length;
  total.correctBefore += original.filter(term => term.exact).length;
  total.correctAfter += corrected.filter(term => term.exact).length;
  total.recovered += corrected.filter((term, index) => term.exact && !original[index].exact).length;
  total.regressed += corrected.filter((term, index) => !term.exact && original[index].exact).length;
  total.changed += Number(changed);
  total.unchangedChecks += Number(preserve);
  total.unexpectedChanges += Number(preserve && changed);
  console.log(JSON.stringify({
    id, split, vod: clip.vod, start: clip.start, end: clip.end,
    reference: clip.reference, before: raw, after, changed, original, corrected,
  }));
  if (expectedAfter !== undefined) assert.equal(after, expectedAfter, id);
}
console.log(JSON.stringify({totals}));
for (const [split, total] of Object.entries(totals)) {
  assert.equal(total.regressed, 0, `${split}: a correct term became inaccurate`);
  assert.equal(total.unexpectedChanges, 0, `${split}: a protected transcript was modified`);
}
