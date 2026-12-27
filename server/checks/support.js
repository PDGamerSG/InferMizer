'use strict';

// Throwaway databases for the checks.
const { execFileSync, spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');

const images = { postgres: process.env.TEST_POSTGRES_IMAGE ?? 'postgres:18', neo4j: process.env.TEST_NEO4J_IMAGE ?? 'neo4j:2026-community' };
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const missing = spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0 && 'Docker is not running, so the storage checks were skipped';
const names = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function start(kind, port, ...options) {
  const name = 'infermizer-test-' + kind + '-' + randomBytes(4).toString('hex');
  names.push(name);
  docker('run', '-d', '--name', name, '-p', '127.0.0.1::' + port, ...options, images[kind]);
  return Number(docker('port', name, String(port)).split(':').at(-1));
}

async function until(work) {
  const end = Date.now() + 90000;
  for (;;) {
    try { return await work(); } catch (error) { if (Date.now() > end) throw error; await pause(500); }
  }
}

const stop = () => { for (const name of names.splice(0)) try { docker('rm', '-f', '-v', name); } catch { /* It never started. */ } };

module.exports = { missing, start, until, stop };
