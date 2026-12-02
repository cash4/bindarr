// components/scanner/scanDecision.js, tested here because the test runner reads
// src/utils.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanDecision, sameCard, sameNumber, rankByScore, sanitizeScanPrinting, resolveScanPrinting } from '../components/scanner/scanDecision.js';
import { SCAN_MATCH_MIN_SCORE, SCAN_MATCH_MIN_INLIERS } from '../components/scanner/scanConstants.js';

const cand = (name, set, number, score, inliers) => ({ name, set, number, score, inliers });

test('a clear embedding match is filed', () => {
  const d = scanDecision({ candidates: [cand('Pikachu', 'sv1', '25', 0.9), cand('Raichu', 'sv1', '26', 0.6)], verified: false });
  assert.equal(d.confident, true);
  assert.equal(d.confidentPick, true);
  assert.equal(d.top.name, 'Pikachu');
});

test('below the score gate, or with nothing at all, it asks', () => {
  const low = scanDecision({ candidates: [cand('Pikachu', 'sv1', '25', SCAN_MATCH_MIN_SCORE - 0.01)], verified: false });
  assert.equal(low.confident, false);
  assert.equal(low.confidentPick, false);
  const none = scanDecision({ candidates: [], verified: false });
  assert.equal(none.top, null);
  assert.equal(none.confidentPick, false);
});

test('ORB answers gate on inliers instead of the cosine', () => {
  const enough = scanDecision({ candidates: [cand('Island', 'm19', '264', 0, SCAN_MATCH_MIN_INLIERS)], verified: true });
  assert.equal(enough.confidentPick, true);
  const few = scanDecision({ candidates: [cand('Island', 'm19', '264', 0.99, SCAN_MATCH_MIN_INLIERS - 1)], verified: true });
  assert.equal(few.confidentPick, false);
});

test('two printings of one card that nearly tie go to the picker', () => {
  const d = scanDecision({ candidates: [cand('Island', 'm19', '264', 0.9), cand('Island', 'dom', '250', 0.89)], verified: false });
  assert.equal(d.ambiguousPrinting, true);
  assert.equal(d.confidentPick, false);
  // ORB: within 70% of the top's inliers.
  const orb = scanDecision({ candidates: [cand('Island', 'm19', '264', 0, 20), cand('Island', 'dom', '250', 0, 14)], verified: true });
  assert.equal(orb.ambiguousPrinting, true);
  // Different cards are not a printing question.
  const other = scanDecision({ candidates: [cand('Island', 'm19', '264', 0, 20), cand('Swamp', 'm19', '268', 0, 19)], verified: true });
  assert.equal(other.ambiguousPrinting, false);
});

test("the server's ambiguousPrinting flag wins; without it the local check decides (PROV-10)", () => {
  const clear = [cand('Lightning Bolt', 'm10', '146', 0.95), cand('Shock', 'm19', '156', 0.5)];
  assert.equal(scanDecision({ candidates: clear, verified: false }).confidentPick, true, 'an older server sends no flag');
  const flagged = scanDecision({ candidates: clear, verified: false, ambiguousPrinting: true });
  assert.equal(flagged.ambiguousPrinting, true);
  assert.equal(flagged.confidentPick, false);
  assert.equal(scanDecision({ candidates: clear, verified: false, ambiguousPrinting: false }).confidentPick, true);
  assert.equal(scanDecision({ candidates: clear, verified: false, ambiguousPrinting: 'yes' }).confidentPick, true, 'only a real true counts');
});

test('a narrow embedding margin asks, whatever the names', () => {
  const d = scanDecision({ candidates: [cand('Pikachu', 'sv1', '25', 0.88), cand('Pichu', 'sv2', '30', 0.87)], verified: false });
  assert.equal(d.lowMargin, true);
  assert.equal(d.confidentPick, false);
});

test('a card the catalog does not know is never filed automatically', () => {
  const d = scanDecision({ candidates: [cand('Pikachu', 'sv1', '25', 0.95), cand('Raichu', 'sv1', '26', 0.5)], verified: false, notInCatalog: true, gap: 0.06 });
  assert.equal(d.confident, true);
  assert.equal(d.confidentPick, false);
  assert.equal(d.instantAutoAdd, false);
  assert.equal(d.outcome, 'picker');
  assert.match(d.reason, /not in catalog/i);
});

test('instantAutoAdd allows clear-lead embedding matches and guards close runner-ups', () => {
  // Glare/sleeve match: 0.72 vs 0.44 (margin 0.28 >= 0.10) -> instant auto-add.
  const clearLead = scanDecision({
    candidates: [cand('Charizard', 'sv3', '125', 0.72), cand('Charmander', 'sv3', '26', 0.44)],
    verified: false,
    gap: 0.31,
  });
  assert.equal(clearLead.confidentPick, true);
  assert.equal(clearLead.instantAutoAdd, true);
  assert.equal(clearLead.outcome, 'auto');
  assert.match(clearLead.reason, /clear lead/i);

  // High absolute score with a clean margin (0.83 vs 0.76, margin 0.07 >= 0.05) -> instant auto-add.
  const highClean = scanDecision({
    candidates: [cand('Pikachu', 'sv1', '25', 0.83), cand('Raichu', 'sv1', '26', 0.76)],
    verified: false,
  });
  assert.equal(highClean.instantAutoAdd, true);
  assert.equal(highClean.outcome, 'auto');

  // High score but close runner-up (0.83 vs 0.80, margin 0.03 < 0.05) -> confirm.
  const closeRunner = scanDecision({
    candidates: [cand('Pikachu', 'sv1', '25', 0.83), cand('Pichu', 'sv2', '30', 0.80)],
    verified: false,
  });
  assert.equal(closeRunner.confidentPick, true);
  assert.equal(closeRunner.instantAutoAdd, false);
  assert.equal(closeRunner.outcome, 'confirm');
  assert.match(closeRunner.reason, /close runner-up/i);

  // Medium score with modest margin (0.73 vs 0.67, margin 0.06 < 0.08) -> confirm.
  const modestMargin = scanDecision({
    candidates: [cand('Pikachu', 'sv1', '25', 0.73), cand('Pichu', 'sv2', '30', 0.67)],
    verified: false,
  });
  assert.equal(modestMargin.confidentPick, true);
  assert.equal(modestMargin.instantAutoAdd, false);
  assert.equal(modestMargin.outcome, 'confirm');

  // Medium score with >= 0.08 lead (0.68 vs 0.59, margin 0.09 >= 0.08) -> instant auto-add.
  const solidLead = scanDecision({
    candidates: [cand('Bronzong', 'sv08', '127', 0.68), cand('Whiscash', 'ex13', '55', 0.59)],
    verified: false,
  });
  assert.equal(solidLead.confidentPick, true);
  assert.equal(solidLead.instantAutoAdd, true);
  assert.equal(solidLead.outcome, 'auto');

  // Borderline absolute score (0.58 < 0.62) even with wide margin -> confirm.
  const borderlineScore = scanDecision({
    candidates: [cand('Pikachu', 'sv1', '25', 0.58), cand('Raichu', 'sv1', '26', 0.40)],
    verified: false,
  });
  assert.equal(borderlineScore.confidentPick, true);
  assert.equal(borderlineScore.instantAutoAdd, false);
  assert.equal(borderlineScore.outcome, 'confirm');

  // Single candidate: no runner-up to measure margin, so require >= 0.80.
  assert.equal(scanDecision({ candidates: [cand('Pikachu', 'sv1', '25', 0.82)], verified: false }).instantAutoAdd, true);
  const singleMid = scanDecision({ candidates: [cand('Pikachu', 'sv1', '25', 0.72)], verified: false });
  assert.equal(singleMid.confidentPick, true);
  assert.equal(singleMid.instantAutoAdd, false);
  assert.match(singleMid.reason, /single candidate/i);

  // ORB verified path gates on >= 24 inliers.
  assert.equal(scanDecision({ candidates: [cand('Island', 'm19', '264', 0, 24)], verified: true }).instantAutoAdd, true);
  assert.equal(scanDecision({ candidates: [cand('Island', 'm19', '264', 0, 18)], verified: true }).instantAutoAdd, false);
});

test('sameCard matches by set and number, leading zeros aside', () => {
  assert.equal(sameNumber('013', '13'), true);
  assert.equal(sameNumber('', ''), false);
  assert.equal(sameCard({ number: '013', set_id: 'SV1' }, { number: '13', set: 'sv1' }), true);
  assert.equal(sameCard({ number: '13', set_id: 'x', set_name: 'Base Set' }, { number: '13', set: 'base set' }), true);
  assert.equal(sameCard({ number: '14', set_id: 'sv1' }, { number: '13', set: 'sv1' }), false);
  assert.equal(sameCard(null, { number: '13', set: 'sv1' }), false);
});

test('search results rank by score, then by having art', () => {
  const ranked = rankByScore([
    { id: 'a', score: 0.2 }, { id: 'b' }, { id: 'c', score: 0.9 }, { id: 'd', image_url: 'x' },
  ]);
  assert.deepEqual(ranked.map(r => r.id), ['c', 'a', 'd', 'b']);
});

test('sanitizeScanPrinting keeps only finishes valid for the active game', () => {
  const pokemon = [{ value: 'Normal' }, { value: 'Holofoil' }, { value: 'Reverse Holofoil' }];
  const mtg = [{ value: 'Normal' }, { value: 'Holofoil' }];
  assert.equal(sanitizeScanPrinting('Reverse Holofoil', pokemon), 'Reverse Holofoil');
  assert.equal(sanitizeScanPrinting('Reverse Holofoil', mtg), '');
  assert.equal(sanitizeScanPrinting('Holofoil', mtg), 'Holofoil');
  assert.equal(sanitizeScanPrinting('', pokemon), '');
  assert.equal(sanitizeScanPrinting(null, pokemon), '');
});

test('resolveScanPrinting applies a locked finish, or falls back to rarity when Auto', () => {
  assert.equal(resolveScanPrinting({ rarity: 'Common' }, 'Reverse Holofoil'), 'Reverse Holofoil');
  assert.equal(resolveScanPrinting({ rarity: 'Rare Holo' }, 'Normal'), 'Normal');
  assert.equal(resolveScanPrinting({ rarity: 'Ultra Rare' }, 'Normal', { quickAdd: true }), 'Normal');
  assert.equal(resolveScanPrinting({ rarity: 'Rare Holo' }, ''), 'Holofoil');
  assert.equal(resolveScanPrinting({ rarity: 'Common' }, ''), 'Normal');
  assert.equal(resolveScanPrinting({ rarity: 'Ultra Rare' }, ''), 'Normal');
  assert.equal(resolveScanPrinting({ rarity: 'Ultra Rare' }, '', { quickAdd: true }), 'Holofoil');
});
