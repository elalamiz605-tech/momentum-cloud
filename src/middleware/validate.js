// Validates req.body with a zod schema; replaces it with the parsed value.
import { HttpError } from './errors.js';

export const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body ?? {});
  if (!result.success) return next(new HttpError(400, 'validation_error', result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))));
  req.body = result.data;
  next();
};

/** Path parameters that feed uuid columns: anything else is a 404, not a database error. */
export const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v));
