'use strict';

const { sample } = require('metautil');
const { greet } = require('./helper.js');
const { User } = require('./user.js');

const createRandom = (names) => new User(sample(names));

module.exports = { sample, greet, User, createRandom };
