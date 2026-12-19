/**
 * network.js — Interfaces réseau locales + test TCP des services du projet
 * (FXServer, txAdmin, MariaDB, Ollama…).
 */
const os = require('os');
const net = require('net');
const settings = require('./settings');

function probe(host, port, timeout = 900) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const sock = net.connect({ host, port });
    const done = (up) => { sock.destroy(); resolve({ up, ms: up ? Date.now() - t0 : null }); };
    sock.setTimeout(timeout, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

async function info() {
  const interfaces = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) interfaces.push({ name, address: a.address, mac: a.mac });
  }
  const services = await Promise.all(
    (settings.get().network.services || []).map(async (s) => ({ ...s, ...(await probe(s.host, Number(s.port))) }))
  );
  return { hostname: os.hostname(), interfaces, services };
}

module.exports = { info, probe };
