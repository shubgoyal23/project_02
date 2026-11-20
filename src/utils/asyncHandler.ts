import type { NextFunction, Request, RequestHandler, Response } from "express";

// Express 5 already forwards rejected promises, but keeping the wrapper makes
// handlers explicit about returning a promise and matches the api server.
const asyncHandler =
   <P = Record<string, string>>(
      handler: (req: Request<P>, res: Response, next: NextFunction) => Promise<unknown>
   ): RequestHandler<P> =>
   (req, res, next) => {
      Promise.resolve(handler(req, res, next)).catch(next);
   };

export { asyncHandler };
