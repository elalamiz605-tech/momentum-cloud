// Validates req.body with a zod schema; replaces it with the parsed value.
import { HttpError } from './errors.js';

export const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body ?? {});
  if (!result.success) return next(new HttpError(400, 'validation_error', result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))));
  req.body = result.data;
  next();
};
