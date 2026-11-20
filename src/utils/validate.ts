import { ApiError } from "./ApiError.js";

// Request bodies are untrusted JSON: a field may be an object, array or number.
// These helpers coerce to the expected primitive or reject the request.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Firestore auto ids are 20 chars of [A-Za-z0-9]
const MESSAGE_ID_RE = /^[A-Za-z0-9]{1,64}$/;

export const str = (
   value: unknown,
   name: string,
   { max = 200, required = true }: { max?: number; required?: boolean } = {}
): string => {
   if (value === undefined || value === null || value === "") {
      if (required) throw new ApiError(400, `${name} is required`);
      return "";
   }
   if (typeof value !== "string") {
      throw new ApiError(400, `${name} must be a string`);
   }
   const v = value.trim();
   if (required && !v) throw new ApiError(400, `${name} is required`);
   if (v.length > max) {
      throw new ApiError(400, `${name} can be at most ${max} characters`);
   }
   return v;
};

export const uuid = (value: unknown, name = "id"): string => {
   if (typeof value !== "string" || !UUID_RE.test(value)) {
      throw new ApiError(400, `Invalid ${name}`);
   }
   return value.toLowerCase();
};

export const uuidList = (value: unknown, name = "memberIds", max = 256): string[] => {
   if (!Array.isArray(value)) {
      throw new ApiError(400, `${name} must be a list`);
   }
   if (value.length > max) {
      throw new ApiError(400, `Too many ${name}`);
   }
   return [
      ...new Set(
         value.map((v) => {
            if (typeof v !== "string" || !UUID_RE.test(v)) {
               throw new ApiError(400, `${name} must contain valid user ids, got ${JSON.stringify(v)}`);
            }
            return v.toLowerCase();
         })
      ),
   ];
};

export const messageId = (value: unknown): string => {
   if (typeof value !== "string" || !MESSAGE_ID_RE.test(value)) {
      throw new ApiError(400, "Invalid messageId");
   }
   return value;
};

export const intInRange = (
   value: unknown,
   name: string,
   { min, max, fallback }: { min: number; max: number; fallback: number }
): number => {
   if (value === undefined || value === "") return fallback;
   const n = typeof value === "string" ? Number(value) : NaN;
   if (!Number.isInteger(n) || n < min || n > max) {
      throw new ApiError(400, `${name} must be an integer between ${min} and ${max}`);
   }
   return n;
};

// req.body is undefined without a JSON content type, and could be any JSON value.
export const bodyOf = (req: { body?: unknown }): Record<string, unknown> =>
   req.body && typeof req.body === "object" && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
