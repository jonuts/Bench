// OAuth discovery documents for connected apps; see server/oauth.js.
import { handleOAuth } from '../../server/oauth.js';

export const onRequest = (context) => handleOAuth(context.request, context.env, context);
