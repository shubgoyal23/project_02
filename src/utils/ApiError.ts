class ApiError extends Error {
   readonly statusCode: number;
   readonly errors: unknown[];
   readonly success = false;

   constructor(statusCode: number, message = "Something went wrong", errors: unknown[] = []) {
      super(message);
      this.name = "ApiError";
      this.statusCode = statusCode;
      this.errors = errors;
      Error.captureStackTrace(this, this.constructor);
   }
}

export { ApiError };
