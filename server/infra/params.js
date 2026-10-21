'use strict';
// Typed SQL parameter markers. Pure data: no database driver is needed to build them.
const typed = (t, v) => ({ __t: t, v });
const p = { int: (v) => typed('int', v), dec: (v) => typed('dec', v), bit: (v) => typed('bit', v), date: (v) => typed('date', v), dt: (v) => typed('dt', v), str: (v) => typed('str', v) };
module.exports = { typed, p };
