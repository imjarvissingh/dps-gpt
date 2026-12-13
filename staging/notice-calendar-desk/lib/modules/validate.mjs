// Shared by the attendance and visitor contracts (F6-B, frozen). Extends the operations validator
// (lib/ops/schema.mjs, untouched) with the few types the new modules need: boolean, nullable
// integers and date-times with an explicit UTC offset. Same return convention: a list of
// offending paths, empty when valid.
import { validate as base } from '../ops/schema.mjs';
import { OpsError } from '../ops/http.mjs';

export const uuid = { type:'string', format:'uuid' };
export const date = { type:'string', format:'date' };
export const instant = { type:'string', format:'instant', minLength:20, maxLength:40 };
export const line = max => ({ type:'string', minLength:1, maxLength:max });
export const int = (minimum, maximum) => ({ type:'integer', minimum, maximum });
export const bool = { type:'boolean' };
export const oneOf = (...values) => ({ type:'string', enum:values });
export const object = (properties, required = []) => ({ type:'object', additionalProperties:false, properties, required });
export const list = (items, maxItems) => ({ type:'array', items, maxItems });

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;

export function validate(schema, value, path = '$') {
  if (schema.type === 'boolean') return typeof value === 'boolean' ? [] : [path + ' must be true or false'];
  if (schema.format === 'instant') {
    return typeof value === 'string' && INSTANT.test(value) && !Number.isNaN(Date.parse(value)) ? [] : [path + ' must be a date-time with an explicit UTC offset'];
  }
  if (schema.type === 'object' && schema.properties) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [path + ' must be an object'];
    const missing = (schema.required ?? []).filter(k => !Object.hasOwn(value, k)).map(k => path + '.' + k + ' is required');
    return [...missing, ...Object.entries(value).flatMap(([k, v]) =>
      Object.hasOwn(schema.properties, k) ? validate(schema.properties[k], v, path + '.' + k) : [path + '.' + k + ' is not allowed'])];
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return [path + ' must be an array'];
    if (value.length > schema.maxItems) return [path + ' has too many items'];
    return value.flatMap((v, i) => validate(schema.items, v, path + '[' + i + ']'));
  }
  return base(schema, value, path);
}
export function check(schema, value, code = 'validation_failed') {
  const fields = validate(schema, value);
  if (fields.length) throw new OpsError(code, 'Check the highlighted fields.', fields.slice(0, 20));
}
