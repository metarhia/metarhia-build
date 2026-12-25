'use strict';

const parseText = (text) => text.split(',');
const formatList = (list) => list.join(',');

module.exports = { parse: parseText, format: formatList };
