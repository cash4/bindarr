'use strict';

// Per-game custom finishes/parallels (Chrome, Refractor, Etched Foil, Gold /50, ...).
// Mounted at /api/finishes behind the authentication gate (routes/mounts.js).
const express = require('express');
const db = require('../db');
const games = require('../utils/games');

const router = express.Router();

// Built-in default finishes per game. Value is what gets stored in
// `collection.printing`; label is the default English display name.
const DEFAULT_FINISHES = {
  pokemon: [
    { value: 'Normal', label: 'Normal' },
    { value: 'Holofoil', label: 'Holofoil' },
    { value: 'Reverse Holofoil', label: 'Reverse Holofoil' },
    { value: '1st Edition', label: '1st Edition' },
    { value: 'Promo', label: 'Promo' },
  ],
  mtg: [
    { value: 'Normal', label: 'Nonfoil' },
    { value: 'Holofoil', label: 'Foil' },
    { value: 'Etched Foil', label: 'Etched Foil' },
    { value: 'Borderless Foil', label: 'Borderless Foil' },
  ],
  lorcana: [
    { value: 'Normal', label: 'Nonfoil' },
    { value: 'Holofoil', label: 'Foil' },
    { value: 'Enchanted', label: 'Enchanted' },
  ],
  yugioh: [
    { value: 'Normal', label: 'Unlimited' },
    { value: '1st Edition', label: '1st Edition' },
    { value: 'Starlight / QCR', label: 'Starlight / QCR' },
  ],
  sports: [
    { value: 'Normal', label: 'Base' },
    { value: 'Chrome', label: 'Chrome' },
    { value: 'Refractor', label: 'Refractor' },
    { value: 'Prizm', label: 'Prizm' },
    { value: 'Numbered', label: 'Numbered' },
    { value: 'Auto', label: 'Auto' },
    { value: 'Relic', label: 'Relic' },
  ],
};

function defaultsForGame(game) {
  const g = String(game || '').toLowerCase();
  if (DEFAULT_FINISHES[g]) return DEFAULT_FINISHES[g];
  const info = games.get(g);
  if (info?.printings === 'edition') return DEFAULT_FINISHES.yugioh;
  if (info?.printings === 'foil') return [{ value: 'Normal', label: 'Nonfoil' }, { value: 'Holofoil', label: 'Foil' }];
  return DEFAULT_FINISHES.pokemon;
}

// GET /api/finishes[?game=sports]
router.get('/', async (req, res) => {
  try {
    const gameRaw = req.query.game ? String(req.query.game).trim().toLowerCase() : '';
    const rows = gameRaw
      ? await db.all(
          `SELECT id, game, name FROM custom_finishes WHERE user_id = ? AND LOWER(game) = ? ORDER BY name ASC`,
          [req.user.id, gameRaw]
        )
      : await db.all(
          `SELECT id, game, name FROM custom_finishes WHERE user_id = ? ORDER BY game ASC, name ASC`,
          [req.user.id]
        );

    if (gameRaw) {
      const defaults = defaultsForGame(gameRaw);
      const seen = new Set(defaults.map(d => d.value.toLowerCase()));
      const custom = rows.filter(r => !seen.has(String(r.name).toLowerCase()));
      return res.json({
        game: gameRaw,
        defaults,
        custom,
        all: [...defaults, ...custom.map(c => ({ value: c.name, label: c.name, id: c.id, custom: true }))],
      });
    }

    const byGame = {};
    for (const r of rows) {
      const g = String(r.game || '').toLowerCase();
      if (!byGame[g]) byGame[g] = [];
      byGame[g].push({ id: r.id, name: r.name });
    }
    return res.json({ custom: rows, by_game: byGame });
  } catch (err) {
    console.error('Failed to list custom finishes:', err.message);
    res.status(500).json({ error: 'Failed to list finishes' });
  }
});

// POST /api/finishes — { game, name }
router.post('/', async (req, res) => {
  const game = String(req.body?.game || '').trim().toLowerCase();
  const name = String(req.body?.name || '').trim();
  if (!game || !games.parseGame(game)) {
    return res.status(400).json({ error: 'A valid game is required.' });
  }
  if (!name || name.length > 60) {
    return res.status(400).json({ error: 'Finish name must be 1 to 60 characters.' });
  }
  try {
    await db.run(
      `INSERT OR IGNORE INTO custom_finishes (user_id, game, name) VALUES (?, ?, ?)`,
      [req.user.id, game, name]
    );
    const row = await db.get(
      `SELECT id, game, name FROM custom_finishes WHERE user_id = ? AND game = ? AND name = ?`,
      [req.user.id, game, name]
    );
    res.status(201).json(row);
  } catch (err) {
    console.error('Failed to save custom finish:', err.message);
    res.status(500).json({ error: 'Failed to save custom finish' });
  }
});

// DELETE /api/finishes/:id
router.delete('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid finish id.' });
  }
  try {
    const result = await db.run(
      `DELETE FROM custom_finishes WHERE id = ? AND user_id = ?`,
      [id, req.user.id]
    );
    if (!result.changes) return res.status(404).json({ error: 'Custom finish not found.' });
    res.json({ deleted: true, id });
  } catch (err) {
    console.error('Failed to delete custom finish:', err.message);
    res.status(500).json({ error: 'Failed to delete custom finish' });
  }
});

module.exports = router;
module.exports.DEFAULT_FINISHES = DEFAULT_FINISHES;
module.exports.defaultsForGame = defaultsForGame;
