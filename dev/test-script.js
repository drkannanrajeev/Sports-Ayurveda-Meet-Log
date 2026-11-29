'use strict';
require('./env');
// Runs the whole API suite with the Google Sheet reached through apps-script/Code.gs (against a mock).
process.env.SHEETS_MODE = 'script';
require('./test.js');
