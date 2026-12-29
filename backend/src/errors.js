export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}
export const notFound = (what = 'Item') => new ApiError(404, 'not_found', `${what} not found`);
export const parse = (schema, value) => {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const i = r.error.issues[0];
  throw new ApiError(400, 'invalid_request', `${i.path.join('.') || 'request'}: ${i.message}`);
};
