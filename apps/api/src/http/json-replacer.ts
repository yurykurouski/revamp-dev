/** REV-287: `JSON.stringify` replacer that drops Mongoose's version key `__v` at any depth; unlike a `toJSON` transform it also covers lean reads. */
export const omitVersionKey = (key: string, value: unknown): unknown =>
  key === '__v' ? undefined : value;
