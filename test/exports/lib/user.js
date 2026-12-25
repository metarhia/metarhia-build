'use strict';

const { trimName, greet } = require('./helper.js');

class User {
  constructor(name) {
    this.name = trimName(name);
  }

  hello() {
    return greet(this.name);
  }
}

module.exports = { User };
