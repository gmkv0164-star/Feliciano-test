'use strict';
/** Explicit non-200 reply. Plain return values are always sent as 200 JSON, so payload fields can never be mistaken for HTTP codes. */
class Reply { constructor(status, body) { this.status = status; this.body = body; } }
const created = (body) => new Reply(201, body);
module.exports = { Reply, created };
