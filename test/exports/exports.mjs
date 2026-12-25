import { sample } from './metautil.js';

// helper.js

const PREFIX = 'Hello, ';

const greet = (name) => PREFIX + name;
const trimName = (name) => name.trim();

// user.js

class User {
  constructor(name) {
    this.name = trimName(name);
  }

  hello() {
    return greet(this.name);
  }
}

// index.js

const createRandom = (names) => new User(sample(names));

export {
  User,
  sample,
  greet,
};
