'use strict';
// All money maths is done in integer centavos to avoid floating point drift.
const toCentavos = (n) => Math.round(Number(n) * 100);
const fromCentavos = (c) => Math.round(c) / 100;
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const lineTotal = (unitPrice, qty) => fromCentavos(toCentavos(unitPrice) * qty);
const sumMoney = (values) => fromCentavos(values.reduce((a, v) => a + toCentavos(v), 0));
module.exports = { toCentavos, fromCentavos, round2, round3, lineTotal, sumMoney };
