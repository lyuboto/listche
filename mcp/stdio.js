#!/usr/bin/env node
// Local MCP server over stdio, for Claude Desktop, Claude Code, Cursor and other local clients.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

await createServer().connect(new StdioServerTransport());
