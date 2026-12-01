// Every /api/* request lands here; the real app lives in /server.
import { handle } from '../../server/app.js';

export const onRequest = (context) => handle(context.request, context.env, context);
