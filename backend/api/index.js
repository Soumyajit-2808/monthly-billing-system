"use strict";

const { validateStartupConfig } = require("../src/utils/startupConfig");

validateStartupConfig(process.env);

module.exports = require("../src/app");
