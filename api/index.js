'use strict';
// Ponto de entrada da Vercel: todas as chamadas /api/* e /oauth2callback chegam aqui (veja vercel.json).
module.exports = require('../server.js').handler;
