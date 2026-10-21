'use strict';
class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
const badRequest = (msg, details) => new AppError(400, 'BAD_REQUEST', msg, details);
const validation = (details) => new AppError(400, 'VALIDATION_FAILED', 'Some fields are invalid.', details);
const unauthorized = (msg = 'Sign in to continue.') => new AppError(401, 'UNAUTHENTICATED', msg);
const forbidden = (msg = 'Your role is not allowed to do this.') => new AppError(403, 'FORBIDDEN', msg);
const notFound = (msg = 'Record not found.') => new AppError(404, 'NOT_FOUND', msg);
const conflict = (msg, details) => new AppError(409, 'CONFLICT', msg, details);
const tooMany = (msg = 'Too many attempts. Try again later.') => new AppError(429, 'RATE_LIMITED', msg);
module.exports = { AppError, badRequest, validation, unauthorized, forbidden, notFound, conflict, tooMany };
