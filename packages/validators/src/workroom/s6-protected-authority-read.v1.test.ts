import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import fixture from "./s6-protected-authority-read.v1.fixture.json";
import publishedSchema from "./s6-protected-authority-read.v1.schema.json";
import {
  s6ProtectedAuthorityReadRequestV1Schema,
  s6ProtectedAuthorityReadResponseV1Schema,
} from "./s6-protected-authority-read.v1";

const validate = new Ajv2020({ strict: true }).compile(publishedSchema);
const parse = (message: { kind: string }) => (message.kind === "read"
  ? s6ProtectedAuthorityReadRequestV1Schema
  : s6ProtectedAuthorityReadResponseV1Schema).safeParse(message);

describe("S6 protected-authority read v1 published fixture", () => {
  it.each(fixture.valid)("accepts $name in both validators", ({ message }) => {
    expect(validate(message), JSON.stringify(validate.errors)).toBe(true);
    expect(parse(message).success).toBe(true);
  });

  it.each(fixture.invalid)("refuses $name at the labelled layer", ({ message, layer }) => {
    expect(["structure", "cross-field"]).toContain(layer);
    expect(validate(message)).toBe(layer === "cross-field");
    expect(parse(message).success).toBe(false);
  });

  it.each(fixture.boundary)("matches the pinned boundary for $name", ({ message, valid }) => {
    expect(validate(message), JSON.stringify(validate.errors)).toBe(valid);
    expect(parse(message).success).toBe(valid);
  });

  it.each(fixture.receiving)("leaves $name for request correlation", ({ request, candidateReply }) => {
    expect(validate(request), JSON.stringify(validate.errors)).toBe(true);
    expect(validate(candidateReply), JSON.stringify(validate.errors)).toBe(true);
    expect(parse(request).success).toBe(true);
    expect(parse(candidateReply).success).toBe(true);
    expect(candidateReply.receiver).toEqual(request.receiver);
    expect(candidateReply.attempt).not.toEqual(request.attempt);
  });
});
