'use strict';
// Flacher Namespace des Links-Moduls. migrate.js wird bewusst NICHT
// re-exportiert (server.js bindet es direkt per require('./lib/links/migrate')).
const schema = require('./schema');
const sql = require('./sql');
const read = require('./read');
const ops = require('./ops');
const childData = require('./child-data');
const routes = require('./routes');

module.exports = {
  ...schema,
  ...sql,
  ...read,
  ...(({ _impl, ...publicOps }) => publicOps)(ops),
  ...childData,
  ...routes,
};
