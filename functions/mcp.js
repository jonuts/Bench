// The Claude connector (MCP) lives at /mcp; see server/mcp.js.
import { handleMcp } from '../server/mcp.js';

export const onRequest = (context) => handleMcp(context.request, context.env, context);
