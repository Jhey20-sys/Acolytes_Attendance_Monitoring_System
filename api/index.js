/* Entry point on Vercel only. Render and your own computer run server.js directly (npm start). */
'use strict';
process.env.SERVERLESS = '1';
module.exports = require('../server.js');
