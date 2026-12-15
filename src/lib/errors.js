export class AppError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function badRequest(message, code = 'BAD_REQUEST', details) {
  return new AppError(400, code, message, details);
}

export function unauthorized(message = 'Не сте влезли в администраторския панел.', code = 'UNAUTHORIZED') {
  return new AppError(401, code, message);
}

export function forbidden(message = 'Нямате достъп до тази операция.', code = 'FORBIDDEN') {
  return new AppError(403, code, message);
}

export function notFound(message = 'Ресурсът не е намерен.', code = 'NOT_FOUND') {
  return new AppError(404, code, message);
}

export function conflict(message, code = 'CONFLICT') {
  return new AppError(409, code, message);
}

export function tooMany(message = 'Твърде много заявки. Опитайте отново след малко.', code = 'RATE_LIMITED') {
  return new AppError(429, code, message);
}

export function assert(condition, factory) {
  if (!condition) throw factory();
}

export function publicError(error) {
  if (error instanceof AppError) {
    return { status: error.status, body: { error: error.code, message: error.message, details: error.details } };
  }
  return {
    status: 500,
    body: { error: 'INTERNAL_ERROR', message: 'Възникна неочаквана сървърна грешка.' }
  };
}
