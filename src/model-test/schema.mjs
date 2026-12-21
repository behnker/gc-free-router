// A small JSON Schema checker for the forms the fixtures give: type, enum, const,
// required, properties, additionalProperties, items, minItems, maxItems,
// uniqueItems, minLength, maxLength, pattern, minimum, maximum. No dependencies.
// Returns every error, each with the place in the answer ("sections[2].kind").

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
const fits = (v, type) => type === typeOf(v) || (type === "number" && typeof v === "number" && Number.isFinite(v));
const at = (where, key) => (typeof key === "number" ? `${where}[${key}]` : where ? `${where}.${key}` : key);

export function validate(value, schema, where = "") {
  const errors = [];
  const say = (text) => errors.push(`${where || "the answer"}: ${text}`);
  if (!schema || typeof schema !== "object") return errors;
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => fits(value, t))) {
      say(`should be ${types.join(" or ")}, is ${typeOf(value)}`);
      return errors;
    }
  }
  if ("const" in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) say(`should be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) say(`should be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`);
  if (typeof value === "string") {
    if (Number.isFinite(schema.minLength) && [...value].length < schema.minLength) say(`should have at least ${schema.minLength} characters`);
    if (Number.isFinite(schema.maxLength) && [...value].length > schema.maxLength) say(`should have at most ${schema.maxLength} characters`);
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) say(`should match ${schema.pattern}`);
  }
  if (typeof value === "number") {
    if (Number.isFinite(schema.minimum) && value < schema.minimum) say(`should be at least ${schema.minimum}`);
    if (Number.isFinite(schema.maximum) && value > schema.maximum) say(`should be at most ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (Number.isFinite(schema.minItems) && value.length < schema.minItems) say(`should have at least ${schema.minItems} items`);
    if (Number.isFinite(schema.maxItems) && value.length > schema.maxItems) say(`should have at most ${schema.maxItems} items`);
    if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) say("should have no item twice");
    if (schema.items) value.forEach((v, i) => errors.push(...validate(v, schema.items, at(where, i))));
  }
  if (typeOf(value) === "object") {
    for (const key of schema.required || []) if (!(key in value)) say(`${key} is missing`);
    const props = schema.properties || {};
    for (const [key, v] of Object.entries(value)) {
      if (props[key]) errors.push(...validate(v, props[key], at(where, key)));
      else if (schema.additionalProperties === false) say(`${key} is not part of the form`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === "object") errors.push(...validate(v, schema.additionalProperties, at(where, key)));
    }
  }
  return errors;
}
