'use strict';

const PREFIX = 'Hello, ';

const greet = (name) => PREFIX + name;
const trimName = (name) => name.trim();

module.exports = {
  // Shared with other modules
  PREFIX,
  trimName,
  // Public
  greet,
};
