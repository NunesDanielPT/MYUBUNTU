'use strict';
const fs = require('fs');
const path = require('path');

const TZ = process.env.TZ || 'Europe/Lisbon';
const DATA_DIR = process.env.DATA_DIR || '/data';

function dayKey(d = new Date()) {
  return d.toLocaleDateString('sv-SE', { timeZone: TZ }); // YYYY-MM-DD
}
function hourKey(d = new Date()) {
  return d.toLocaleString('sv-SE', { timeZone: TZ, hour12: false }).slice(0, 13); // YYYY-MM-DD HH
}

function ensureDataDir() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (_) { /* ignore */ }
}

function loadJSON(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function saveJSON(name, obj) {
  ensureDataDir();
  const file = path.join(DATA_DIR, name);
  const tmp = file + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, file);
  } catch (e) {
    console.error('[data] could not save', name, e.message);
  }
}

module.exports = { TZ, DATA_DIR, dayKey, hourKey, loadJSON, saveJSON, ensureDataDir };
